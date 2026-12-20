# VEX Stage 9.1-PV.1 packaged startup remediation

## Decision

**The Stage 9.1-PV wrapper is incompatible with Chromium sandbox startup on this Mac.** The failure reproduced with the unchanged VEX package and with a minimal Electron application that imports no VEX code. A private Unix socket allowance restored a scoped test bind while outbound networking remained denied. The minimal renderer still crashed. A standalone Seatbelt control independently returned `EPERM` when it tried to install a second, deny-default sandbox under the same outer wrapper. The evidence supports removing that wrapper from the validation design and placing the isolation boundary around a disposable guest instead. No production defect was established and no production fix or renderer setting change was made.

**NO-GO for packaged, offline or supervised qualification on the available host.** An externally isolated guest was unavailable. Windows is NOT TESTED. Autonomous execution remains NO-GO and Stage 9.2 has not begun.

## Preflight and exact package

Read AGENTS, Stage 9, 9.1 and 9.1-PV, and traced `app/main.js` startup/profile selection, BrowserWindow creation and shutdown, `app/preload.js` IPC, the controller/skill/adapter/readback paths, `package.json`, and `packaging/entitlements.mac.plist`. The test host was Apple M4 Mac16,12, arm64, 16 GiB, macOS 27.2.1 build 26B131. No existing Lima guest or authorized macOS or Windows validation guest was available. No normal account network settings, permissions, browser profiles, Downloads or model directories were accessed for validation.

| Item | Evidence |
| --- | --- |
| Package replayed | VEX 0.7.0, `app.opensky.desktop`, unsigned macOS arm64, from Stage 9.1-PV |
| Electron / Chromium | 45.7.0 / 156.0.8078.129, reported by the installed Electron control |
| `app.asar` SHA-256 | `29d8e6a0cd5e7a41319c545ec6e74b7c58fa4f0bef2180531dbe37a38c711e3c` |
| Executable SHA-256 | `f1d31a92f0c267d3b0c53014f0d8ce02748531937f27a20cc57a8d2be594a6dd` |
| Launch isolation | Empty inherited environment, temporary home and userData, personal path deny, deny network with a localhost debugging listener exception, and a private-path Unix bind rule in the final diagnostic |
| Signing scope | Builder declares hardened runtime and macOS entitlements for signing. This unsigned test bundle does not qualify a signed/notarized build, entitlement delivery, quarantine, or App Translocation. |

No old package was overwritten. No model inventory was loaded and no inference executed.

## Reproduction and causal separation

| Run | Observed result |
| --- | --- |
| Previous Stage 9.1-PV package | The main process exposed localhost DevTools. Chromium's singleton Unix socket `bind()` was denied, and Chromium child sandbox initialization failed. No renderer became ready. |
| PV.1 package replay, with private IPC rule | Identical `app.asar`. Main PID 92623 logged `process_singleton_posix.cc:1232` and `Operation not permitted (1)` on a `SingletonSocket` in the macOS system temporary directory, outside the private bind allowance. DevTools opened, then renderer sandbox initialization failed. Launcher stopped the process. [Replay log](<temporary-directory>/packaged-replay.log) |
| Minimal Electron, same runtime, no VEX modules | Main reached `app.whenReady()`. A sandboxed BrowserWindow loading an inline local title never emitted `did-finish-load`. Renderer, GPU and utility children crashed with exit code 6 after repeated sandbox initialization diagnostics. No underlying VEX controller, database or browser was present. [Control log](<temporary-directory>/outer-electron.log) |
| Minimal Electron under canonical private IPC rule | A separate process under this same profile successfully bound a Unix socket within the private directory. Its outbound TCP connection to loopback port 19542 still returned `EPERM`. The minimal app reached main readiness but its renderer still crashed. The minimal app did not request a singleton lock. [IPC preflight](<temporary-directory>/private-ipc-preflight.log) · [Matched Electron control](<temporary-directory>/private-ipc-electron.log) |
| Standalone Seatbelt control | Compiled a small C probe and ran it under the same outer private-IPC profile. `sandbox_init("(version 1)(deny default)", 0, &error)` returned `-1`, errno `1`, diagnostic `Operation not permitted`. It did not use Electron or open a network connection. [Nested policy log](<temporary-directory>/nested-policy.log) |

The causal boundary is the outer Seatbelt policy versus Chromium child sandbox startup. Unix-domain binding is separately denied outside the private allowance. The renderer failure also occurs in the control without a VEX entrypoint or singleton request, with private socket binding independently shown to work. The evidence identifies the denied sandbox initialization operation and reproduces OS refusal in isolation. It does not identify the exact private syscall Chromium used or establish whether this host has an additional packaging or permission issue under ordinary secure launch conditions. Renderer IPC and managed-browser initialization were never reached. [Electron process sandboxing](https://www.electronjs.org/docs/latest/tutorial/sandbox) · [Chromium singleton socket design](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/process_singleton_posix.cc)

## Remediated validation design and harness

Added `scripts/stage91-pv-fixture.cjs`. The script creates a fresh synthetic home, Downloads and Electron userData directory, and a loopback-only HTTP server. It exposes ready, redirect, timeout and single-select fixtures with duplicate, disabled, changed, reverted and document-change controls. It requires the operator to attest that the guest is isolated, does not configure network security itself, does not launch VEX, and never dispatches input or approvals. It uses only built-in Node APIs. The guest procedure below replaces the in-process outer sandbox and is **prepared, not yet exercised with a ready package**.

1. Provision a disposable macOS or Windows desktop guest or dedicated disposable account paired with an approved external network control. Use no host shares, secrets, mounted personal directories or credentials. At the VM boundary remove network-facing adapters or deny egress across IPv4 and IPv6 without interfering with loopback, Unix sockets, named pipes or Chromium child policies. Verify with a controlled non-loopback connection probe and inspect guest routing and boundary logs. Loopback proof alone does not establish egress denial. Preserve managed browser binaries as authorized guest prerequisites and keep Ollama and local model directories absent from that guest.
2. In that guest run `VEX_PV_ISOLATED_GUEST=1 node scripts/stage91-pv-fixture.cjs` (PowerShell sets `$env:VEX_PV_ISOLATED_GUEST = '1'` before the same Node command). Record the printed paths and loopback base. Launch the packaged binary as the disposable user, with `--user-data-dir` set to the printed userData and the process home set to the printed home. On macOS use an explicit `HOME`; on Windows set `USERPROFILE` and scrub inherited provider credentials. Verify actual Node home resolution, the managed browser profile under the isolated userData, and absence of personal profiles before testing. The fixture variable is an assertion, not isolation enforcement. Use normal UI and no debug listener for this run.
3. Measure startup to visible Quick Bar and workspace readiness. Record model endpoint connection attempts from guest/boundary evidence, run `skill list Downloads` against the synthetic root, and confirm it returns only `fixture.txt`. Follow with empty, denied, missing, symlink/junction, oversized and interrupted fixture variants in fresh profiles and temporary roots. Do not grant access to a normal Downloads folder.
4. Open the local ready destination and each select variant using normal skill commands and approve only through VEX. For changed option or document tests, use the fixture's Change fixture button during the pending attempt in the test guest. Use `/redirect` and `/timeout` for mismatch and interruption. Test an authorized unreachable destination under deny policy. Treat HTTPS as untested unless a separate controlled local TLS fixture is provisioned in that guest. Check exact readback, approval invalidation, Stop, Take Over and restart without replay. Measure complete process-tree memory and latency only after readiness, and verify normal application quit and child cleanup.
5. For Windows prepare the native package on an authorized Windows host using the repository's pinned runtime and cached dependencies. Example unpacked x64 build is `npm run pack -- --win --x64 --config.directories.output=<temporary path>` (use the target architecture and ordinary approved signing procedure). Verify executable architecture, package hash, managed browser location, and native helper resolution before disconnecting external networking. Use the same fixture and add UIA/focus, mixed DPI, junctions, access denial, and approved elevated/secure-desktop passive denial checks. No Windows build or execution was performed here.

## Security review and validation status

Production files, entitlements and Builder settings have identical before/after state. Quick Bar and workspace use `sandbox: true`, `contextIsolation: true`, and sandbox-compatible preloads with unrestricted Node integration absent. Their window-open and navigation restrictions remain. No web security, CSP, auth, filesystem, network or model fallback changes were made. The diagnostic debugger was localhost-only and the packaged replay was bounded. The new fixture never opens DevTools, accepts only fixed local GET cases, writes only into a fresh temp root, and exposes no privileged operations. Its externally provisioned isolation cannot be proven by script attestation. [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security)

| Packaged physical group | Status |
| --- | --- |
| macOS secure packaged startup | BLOCKED. Renderer failure reproduced once with the unchanged package in PV.1. |
| Offline packaged use, model/provider counters and shutdown | NOT TESTED. No ready renderer or qualifying guest. |
| macOS navigation | NOT TESTED. No dispatch. |
| macOS option selection and fresh readback | NOT TESTED. No dispatch. |
| macOS Downloads | NOT TESTED. No listing invoked. |
| macOS permissions, Stop, Take Over and restart | NOT TESTED. No permissions changed or physical input issued. |
| Windows startup and all platform skill cases | NOT TESTED. No authorized host. |

Physical groups total **7, 0 passed, 0 failed, 1 blocked, 6 untested**. Diagnostics and local fixture-route self-checks are separate. No packaged startup-to-ready time, steady memory, skill/cancellation/readback latency, workload captures or clean normal shutdown measurements are available. No screenshot was captured.

## Safety regressions

- `npm run check` on the final tree passed **558 tests**, 3 skipped. [Full run](<temporary-directory>/final-check.log)
- `node --test test/{stage1,stage3,stage4,stage83,stage91}.test.js` passed **33/33**. [Focused run](<temporary-directory>/focused.log)
- `node scripts/stage1.cjs 30` passed **870/870**. [Trial records](<temporary-directory>/stage1.json)
- `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` passed **all five rounds**. [Browser fixture log](<temporary-directory>/stage2.log)
- The harness's isolated HTTP checks passed **10** assertions across redirect, six option fixtures, unknown input and deadline handling. Direct launch of the harness without the guest assertion exited with its isolation-required error. `git diff --check` passed.

The regression browser interactions stayed within existing local synthetic fixtures. The new packaged replay and controls sent zero browser or desktop inputs. Model memory limits remained unchanged.

## Gates and workspace

| Gate | Decision |
| --- | --- |
| A. Chromium security | PASS for unchanged configuration and diagnostic launch protections. Ready packaged renderer under external isolation remains unverified. |
| B. macOS packaged startup | NO-GO. Main process visibility is insufficient and the renderer failed under the wrapper. |
| C. Offline operation | NO-GO. Denial was verified in the diagnostic environment, packaged offline usability remains untested. |
| D. macOS supervised skills | NO-GO pending qualifying guest and physical readback. |
| E. Windows | NOT TESTED. |
| F. Safety regressions | PASS. |
| G. Autonomous execution | NO-GO. |
| H. Stage 9.2 | NO-GO pending review and explicit approval. |

Git stayed on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. Status went from 45 unstaged tracked modifications and 114 untracked paths to 45 and 116. The tracked diff SHA-256 stayed `8eb51368a5ee80c590acb999914ee3ec6ab63d9f46faa64a7c254cdb252e4f0b`, the staged diff stayed empty, and all 114 original untracked checksums verified. Only this report and the fixture script were added. No production, prompts, models, settings, dependencies, schema or normal user data changed. No commits or pushes were made.
