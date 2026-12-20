# One task engine, two desktop adapters

**Proposed design, 19 December 2026.** Keep the Electron workspace and CommonJS orchestration deployable together. Extract pure decision and state transitions behind typed, versioned interfaces. Keep Node and shell privileges outside the renderer. A native worker is justified when isolation, cancellation, OS frameworks or latency require it. No permanent second planner, Python service or external MCP endpoint is required.

## Starting point

VEX app/main.js:2052–2070 creates the controller. Lines 2141–2147 sandbox and isolate the workspace. app/workspace.html:2109 loads workspace.js. Keep narrow preload functions with per-method argument, sender and window checks as recommended by the [Electron preload guide retrieved through Context7](https://github.com/electron/electron/blob/main/docs/tutorial/tutorial-3-preload.md). app/controls/mac.js:196–255,327–350 and windows.js:76–91,119,185–201 already provide focused controls. app/native.js:46–91,109–149, app/main.js:520–533,1442,1660 and app/pointing.js:102,291 provide input, Escape, capture, takeover and OCR seams.

Freefall has a stronger native reference on both platforms. Its [protocol](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/protocol/README.md) demonstrates a shared brain contract. Its Windows CLI has a narrower mode surface than the Swift product. Starting from it requires product UI, browser ownership, persistent work and Windows parity work, even with existing Rust backends. See [native evidence](FREEFALL_REVERSE_ENGINEERING_REPORT.md).

## Ownership and messages

|Owner|Input and output|Invariant|
|---|---|---|
|Workspace|Goal, approved scope, pause, take over, stop → progress and evidence|Renderer cannot issue arbitrary native actions, CDP methods or scripts.|
|Task and workflow service|Goal → ordered steps, durable attempt IDs, expected state and deadline|Persist intent before dispatch and outcome afterward. Interrupted writes become unknown.|
|Planner and decision service|Bounded structured observation → one typed proposal or clarification|Deterministic intents first. Treat model output and document text as untrusted.|
|Observer|Scoped window, tab or file → observation with generation, target identity, time, roles, labels and redacted bounds|Prefer DOM or AX/UIA. Use OCR and crops only when insufficient.|
|Policy and executor|Proposal plus fresh target → denial, single-use consent or dispatch receipt|Approval binds action, content digest, recipient, target, scope and expiry. Recheck after focus changes.|
|Verifier|Fresh independent observation plus expected predicate → verified, failed, blocked or unknown|A receipt, changed pixels or planner assertion alone cannot close a task.|
|Provider and resource service|Inference lease → bounded response and measured residency|One model across all paths. Offline by default. Separate explicit consent for each remote provider and data class.|
|SQLite service|Event log, checkpoints, conversation and opt-in memory → scoped retrieval|Minimize sensitive fields. Support deletion, expiry, schema migrations and write-failure visibility.|

Flow for “find a document and show its title” should bind an approved folder, resolve canonical paths, reject links escaping scope, read metadata locally and verify the displayed result against that file. A subsequent send is a new sensitive action requiring a recipient and explicit approval. Browser page content cannot authorize it.

## Adapter contract

Expose capabilities, listApps, launch, bindWindow, observe, resolve, perform, subscribeToTakeover, cancel and releaseInputs. Negotiate available operations per session. Reject unsupported actions explicitly. Keep only opaque handles in shared state. Each identity includes process start epoch, window, display configuration, observation generation and element fingerprint. Include document and frame epochs for browser targets. Never let raw coordinates outlive their geometry.

|Operation|macOS|Windows|
|---|---|---|
|App and window binding|NSWorkspace launch, process start and AX window identity|Launch approved executable or app ID, process creation time plus HWND, check owner again on focus|
|Semantic actions|AX attributes, AXPress and value readback|UI Automation control patterns, Invoke, Value, Selection and fresh readback|
|Capture|ScreenCaptureKit `desktopIndependentWindow` filter for one enrolled window; hash-only output, with no composed-display or unobstructed-visibility claim|Windows Graphics Capture scoped item and consent. Treat protected surfaces as unavailable.|
|Input fallback|Quartz events only after AX and hit checks|SendInput only within allowed integrity boundary. Check delivered count and release held inputs on partial delivery.|
|Geometry|Map screen points to pixels with backing scale, crop and origin|Per-monitor DPI-aware physical pixels, virtual desktop offsets including negative origins|
|Safety|Check Accessibility, recording and input monitoring separately. Stop Drive if monitoring fails.|Refuse elevated targets, secure desktop and missing hooks. Never auto-elevate.|
|Resources|Unified physical footprint and pressure|Private RAM, shared GPU allocations, dedicated VRAM and process tree monitoring|

Primary API references include [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit), [Windows Graphics Capture](https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/screen-capture) and [SendInput integrity constraints](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput). An input failure need not identify UIPI as its cause. Verify outcomes and surface uncertainty.

Prefer an inherited private pipe for a helper, bounded message sizes, launch nonce, explicit schema version, timeout and shutdown on parent loss. Stop and human takeover must bypass the planner queue, cancel generation and pending approvals, suppress further input and release keys and buttons. A crashed helper invalidates every outstanding handle. Do not replay a possibly delivered action.

## Browser and validation

Keep app/agent/browser-cdp.js:547–601,782–881 profile isolation, loopback checks and tab selection. Verify browser process ownership, target and exact origin on every transition. Bind the topmost hit receiver, including translucent interceptors. A missing CDP target must never silently convert into a desktop click. Keep personal profiles inaccessible.

Maintain the same replay scenarios on both platforms, plus real-device tests for mixed DPI, display hotplug, moving windows, revoked permissions, modal focus, locked screen, secure input, takeover during drag and worker death after dispatch. Require evidence for both OSes before claiming parity. macOS-first delivery is compatible with this contract only if the Windows fake adapter and build stay in CI from the first change.
