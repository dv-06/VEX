# VEX Stage 9.1-PV.4 managed browser containment

## Decision

**Browser validation remains BLOCKED on the current setup.** The current Electron launch does not configure Brave's independent network stack. An explicit Brave proxy could constrain selected Chromium URL requests, but none of the available and authorized methods establishes an independently verified, process-tree-wide egress boundary while preserving normal sandbox operation. Do not dispatch navigation or selection under this setup.

PV.2 showed packaged VEX startup with the Chromium sandbox enabled. PV.3 independently verified three synthetic Downloads cases. Neither stage established Brave network containment, browser approval enforcement or browser readback. This stage was diagnostic only.

## Current launch architecture

Reviewed AGENTS, the Stage 9.1 implementation and PV through PV.3 reports, [main entry](../app/main.js), [controller](../app/agent/agent.js), [capability router](../app/agent/capabilities.js), [CDP backend](../app/agent/browser-cdp.js), and [fixture harness](../scripts/stage91-pv-fixture.cjs). The host is Apple M4, macOS 27.2.1. The prior package evidence is VEX 0.7.0 arm64 with Electron 45.7.0. No runtime versions were remeasured by launching these apps.

```text
VEX Electron main
  └─ spawned Brave browser process, separate user-data directory
       ├─ renderer processes
       ├─ network / other utility processes
       └─ GPU and other platform helpers as selected by Chromium
```

The child rows describe Chromium's architecture. No process tree was instantiated for this investigation.

1. VEX constructs `BrowserCDPBackend` with `vex-browser-profile` under its Electron userData. The backend validates its profile path against recognized personal browser roots. On startup it reuses a live owned session or closes its previous one, creates its dedicated profile, resolves a configured executable if supplied, otherwise tries installed Brave and then Chrome, and allocates a local ephemeral port. The desktop entry does not inject a custom spawn or executable.
2. The child starts directly with a dedicated user-data directory, remote debugging port, first-run/default-browser prompts disabled, background networking and sync disabled, and an initial `about:blank`. It inherits a copy of the environment. It does not inherit Electron command-line flags, its configured nonforwarding proxy, or its Electron sessions. The child arguments contain no explicit proxy or network-deny configuration. Startup may occur when the controller acquires an observation, before approval of the requested navigation.
3. The backend polls discovery at `127.0.0.1` and checks the listener PID with `lsof` where available on macOS. An explicit PID mismatch is rejected; other lookup failures are tolerated. It validates returned target WebSocket URLs as loopback-only, selects a page target and enables Page, DOM, Accessibility and Runtime over CDP. Tab selection reconnects to a discovered target and attempts activation. This is endpoint validation and an ownership check. No separate application-layer CDP credential is supplied. The fact that VEX connects to loopback does not constrain the browser's outbound sockets.
4. Navigation binds the skill to the approved observation and live frame/document before `Page.navigate`. Fresh readback checks the destination and target scope afterward. These checks govern user-directed navigation and observed success. They do not police browser startup, redirects at the socket layer, DNS, utility-process traffic or page subresources.
5. On close, VEX attempts `Browser.close`, drops the socket, clears active handles, and sends SIGTERM then SIGKILL to its tracked direct browser child if needed. It removes the dedicated profile's stale DevTools marker if present. This is normal teardown and a tracked-child fallback. It does not independently enumerate every descendant after a crash or prove that orphan helpers cannot exist.

## Options and trade-offs

| Approach | Tree, IPv4/IPv6 and transports | Local fixture and verification | Authority and feasibility |
| --- | --- | --- | --- |
| Explicit Brave proxy | Routes supported Chromium requests for both address families as configured. Does not establish an OS deny for direct TCP, UDP, DNS, QUIC, WebRTC, or helper/alternate transport traffic. | A nonforwarding proxy can record routed attempts, but silence at the proxy cannot establish lack of bypass. Loopback usually has an implicit direct path. | An individual explicit launch needs no admin. Applying it to VEX's managed launch would require a test seam or production change. Insufficient here. |
| Restrict Chromium bypass rules | Manual rules can route implicit loopback/link-local bypass traffic into a proxy. Scope remains the Chromium proxy stack on both families. DNS and other transports/children still require separate proof. | A fixture-only proxy could expose approved routes, or an independent policy could allow the local fixture directly. Proxy logs alone do not test direct sockets. | No persistent setting required for command-line use. Current managed launch has no supported argument injection. Insufficient alone. |
| Dedicated fixture browser | Separate profile protects state, while a standalone browser without an OS boundary has no complete IPv4/IPv6, DNS, or alternate-transport guarantee. | Useful for local UI fixtures with independent containment. Attaching an independently launched browser would not establish the production managed launch's properties. | Can launch without admin, but not as a substitute for containment or the actual VEX-managed test. |
| macOS application-level filtering | A suitably deployed filter could cover both families, TCP/UDP, DNS and helpers only if its policy actually covers the entire set of relevant flows and processes. It requires independent verification of coverage. | Explicit loopback exceptions can be designed. Verification needs flow attribution and separate passive evidence of denied traffic. | Installing/approving a filter or changing firewall or DNS policy is outside this stage. No authorized existing policy was available. |
| External guest or host boundary | A no-uplink guest or independently enforced deny-by-default boundary can cover descendants, both families and all transports, including DNS/QUIC/WebRTC, when there is no alternate uplink or host bridge. | Run the fixture inside the boundary and retain loopback. Verify deny from boundary logs and controlled probes, independent of Chrome. | Preferred for eventual qualification. New VM or host settings are expressly ruled out in this stage. |
| Test-only process wrapper | A wrapper with only proxy arguments repeats proxy limitations. A nested Seatbelt deny can affect child IPC and startup; the PV.1 renderer reproduction failed even after a private Unix socket bind succeeded. | A wrapper is useful for environment/path setup and cleanup. It must leave Chromium's own sandbox intact and cannot be credited for unobserved blocking. | No verified wrapper meets these conditions on the existing account. Repeating the known nested Seatbelt failure would not qualify the browser. |

Chromium documents implicit loopback and link-local bypass behaviors and a subtraction rule for manual proxy configurations. An application proxy is not a process-wide socket policy. [Chromium proxy documentation](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md). macOS content filtering is a separate Network Extension mechanism that would need deployment and coverage verification. [Apple content filter providers](https://developer.apple.com/documentation/networkextension/content-filter-providers).

## Diagnostics and gates

Using the existing fixture handler, Node bound separate short-lived HTTP listeners on `127.0.0.1` and `::1`. Each corresponding literal request returned HTTP 200 and the expected fixture body. Both listeners closed. This test proves fixture availability on the host, with no DNS lookup for a hostname. No browser launched. No non-loopback probe was sent, since no eligible boundary had been established to stop it. No DNS, UDP, QUIC, WebRTC, child-process or independent egress monitor was exercised.

| Gate | Decision |
| --- | --- |
| Managed Brave process containment | BLOCKED |
| Chromium child-process containment | BLOCKED |
| Loopback fixture accessibility | PASS for Node over IPv4 and IPv6. Through Brave, NOT TESTED. |
| External IPv4 restriction | NOT TESTED |
| External IPv6 restriction | NOT TESTED |
| DNS containment | NOT TESTED |
| Alternate transport containment | NOT TESTED |
| Independent verification of a Brave egress boundary | BLOCKED |
| Browser skill execution readiness | BLOCKED |

**Exact next step:** Keep both browser skills out of physical validation until a separately authorized external network boundary exists. In that environment, start it before spawning Brave, permit the in-boundary fixture on loopback, and verify deny-by-default for controlled IPv4, IPv6, DNS and UDP attempts plus startup/helper traffic. Then repeat the supervised navigation and selection matrix with production sandbox, scope checks and approvals intact. This is a future prerequisite, not authorization to create a guest or change host policies.

## Preservation

Baseline branch `vex`, HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. No production edits, browser launches, personal profile or Downloads access, system setting changes, stages, commits or pushes. Stage 9.2 was not started.

The tracked diff hash matched preflight and all 117 pre-existing untracked file checksums verified. Status went from 45 unstaged tracked modifications and 117 untracked paths to 45 and 118, with only this report added and an empty staged diff. `git diff --check` passed. The diagnostic used in-memory HTTP listeners and one Node process, all closed at exit. Temporary Git status and checksum snapshots under `/tmp` were removed. No VEX process was found in the diagnostic process check.
