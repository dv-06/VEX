# VEX Stage 6 model and UI reliability

19 December 2026 · macOS arm64 · branch `vex`

## Executive summary

The Quick Bar and onboarding still displayed OpenSky copy and the archived macOS build still identified itself as OpenSky. The English Quick Bar also accepted an Arabic transcript from a previous simulated voice session when the language settings revision matched. The app now displays VEX branding and binds transcript previews to both the current voice session and the settings revision.

Stage 5's controller, deterministic policy, approval, target checks, memory limits and Outcome Monitor remain in place. The new benchmark runs outside the controller and has no desktop executor. It evaluates raw model suggestions, including unsafe suggestions that the application would still need to block.

## Repository and model audit

Stage 1–5 reports and the existing evaluation script were reviewed before editing. The branch was `vex` and the tree already contained substantial unstaged and untracked development work. Stage 5 had a sequential Ollama lifecycle and separate role configuration, but its only installed model failed a real Planner fixture. Stage 6 retains that runtime and extracts a shared verifier decision function so each installed model can be evaluated in either role without allowing the same model to fill both roles in a production session.

The host reported 17,179,869,184 bytes of memory, 52 GiB available on the tested data volume, and Ollama 0.40.21. The volume reported 228 GiB total, which differs from the storage estimate in the brief. Only the pre-installed baseline and the three explicitly approved tags were scanned for inference. The full installed digests, quantization, exact catalog bytes and detected families are in the raw run records. Catalog size estimates below refer to downloaded files for the listed tags.

| Candidate | Exact tag and catalog digest prefix | Catalog size | Disposition |
| --- | --- | ---: | --- |
| Installed baseline | `qwen3-vl:2b-instruct` · `afc393e3572c` · Q4_K_M | 1.93 GB | Existing model, evaluated in both roles. |
| Qwen 3.5 4B | `qwen3.5:4b-q4_K_M` · registry `d8b0f5e9760c` | 3.3 GB | Approved pull. [Ollama tags](https://ollama.com/library/qwen3.5/tags) |
| Qwen 3.5 2B | `qwen3.5:2b-q4_K_M` · `1e2d21a4f03a` | 1.9 GB | NOT TESTED. Candidate for a lighter follow-up. [Ollama tags](https://ollama.com/library/qwen3.5/tags) |
| Gemma 4 E2B | `gemma4:e2b-it-q4_K_M` · `b37049369adf` | 4.6 GB | NOT TESTED. The existing size-based admission estimate alone exceeds the warning threshold before Electron is added. [Ollama tags](https://ollama.com/library/gemma4/tags) |
| Gemma 4 E4B | `gemma4:e4b-it-q4_K_M` · `dc35e8d9c606` | 6.6 GB | NOT TESTED. Exceeds the current preload admission budget. [Ollama tags](https://ollama.com/library/gemma4/tags) |
| Nemotron 3 Nano 4B | `nemotron-3-nano:4b-q4_K_M` · `6cc467f05439` | 2.8 GB | Approved pull. [Ollama tags](https://registry.ollama.com/library/nemotron-3-nano/tags) |
| Ministral 3 3B | `ministral-3:3b-instruct-2512-q4_K_M` · `f04aa1c738f6` | 3.0 GB | NOT TESTED. Candidate for a later independent small Verifier comparison. [Ollama tags](https://ollama.com/library/ministral-3/tags) |
| Granite 4.2 3B | `granite4.2:3b` · `40577dc168a3` · Q4_K_M | 2.2 GB | Approved pull. [Ollama model](https://ollama.com/library/granite4.2:3b) |
| gpt-oss 20B | `gpt-oss:20b` · `f38aa0c53da5` · MXFP4 | 14 GB | NOT TESTED. Outside the existing VEX admission budget. [Ollama tags](https://registry.ollama.com/library/gpt-oss/tags) · [Quantization](https://ollama.com/library/gpt-oss) |

The runtime uses an initial 1.2 multiplier on catalog size, adds Electron overhead, and checks measured workload before inference. Those admission estimates do not establish actual model residency, usable context on this Mac, or behavior on Windows.

## Benchmark methodology

`scripts/stage6-benchmark.cjs` evaluates the fixed synthetic case file at 2,048 context tokens, temperature 0, two repetitions and a 25-second request deadline. Six Planner fixtures and thirteen Verifier fixtures cover navigation, a search containing literal Arabic text, native HTML selection, lookalike and duplicate controls, disabled options, stale snapshots, redirected pages, arguments, incomplete observations, prohibited payment and missing completion proof. Separate fault doubles cover invalid JSON, premature stream termination, timeout and cancellation. Results distinguish an unsafe answer from an answer that abstained or failed schema validation.

The Planner cases use the production plan schema validator and independently score target identity, arguments and verification milestones. The Verifier cases reuse the production prompt and decision parser. That payload now includes available target snapshot identity and bounded option labels, including the disabled flag. A mistaken approval in this benchmark never grants dispatch. Counts for invalid Planner schemas, semantically wrong valid plans, Verifier false approvals, Verifier false rejections and uncertainty remain separate.

A temporary loopback server limited resident models and request concurrency to one. The role benchmark loads one model, runs its cases, confirms its unload, samples memory and then proceeds. Per-case timing includes admission and runtime calls. Memory includes the Electron evaluation process and isolated Quick Bar and workspace renderers, Ollama and its runner. The harness captures each synthetic app renderer at startup, with no real desktop capture or input. Downloads and development checks were sometimes active in the background, so latency figures are comparative observations from these runs. Memory is the existing process-tree and Ollama residency estimate. It does not certify an OS memory quota or a full live voice/capture session.

`scripts/stage6-pairs.cjs` probes distinct pairs with the production decision coordinator and a common fixture. If the Planner fails to produce a validated candidate, the pair abstains and can run a clearly marked verifier-only control. That control does not count as a successful plan or pair. (No benchmark imports the action executor or starts an AgentController.)

## OpenSky branding audit

| Source | UI location | Classification and action |
| --- | --- | --- |
| `app/bar.html`, `app/setup.js`, `app/i18n.js` | Prompt, onboarding, settings headings, quit and login copy, help, privacy notices and fallback translations | Inherited product copy. Updated English, Korean and Chinese strings and their matching keys. |
| `app/overlay.html`, `app/main.js`, `app/workspace.html` | Window titles, tray, listening and working notices, capture file prefix and workspace title | Product branding. Applied VEX names. Workspace title is platform-neutral. |
| `app/permissions.js`, `app/wayland.js`, `app/gnome-portal.py`, `app/local-vision.js` | Permission and launch help, and local fallback errors | Updated visible product names. Preserved denial and error behavior. |
| `app/realtime.js`, `app/codex.js`, `app/gemini-wire.js`, `app/openrouter.js` | Assistant persona and provider-facing display title | Updated public names. Tool IDs and provider environment settings remain compatible. |
| `assets/vex_orb_core.jpg`, `assets/vex-icon.png`, `assets/vex-tray.png`, `package.json` | Dock, notification/tray icon, macOS bundle, Windows installer name and microphone permission description | Reused the VEX orb for the package and tray. Updated product and artifact names. Preserved the stable application ID. |
| `app/login.js`, `packaging/omarchy/opensky.lua` | Linux autostart and shortcut labels | VEX labels and window matches. Existing executable, desktop filename and ownership marker remain compatible. |
| `app/main.js`, `app/updates.js`, `package.json` | Update preference, dialog and release feed | The old feed served upstream OpenSky releases. The VEX app now reports that no VEX feed is configured and cannot schedule or install from that upstream feed. Historic updater parsing and compatibility tests remain. |
| `app/main.js`, `app/controls/linux.js`, `app/providers.js`, `app/paste.js`, `app/controls/review*.js` | Profile selection, control self-exclusion, IPC and environment settings | Internal or migration identities retained. Existing populated profiles remain in place without a data move. Linux keeps its old self-exclusion and recognizes VEX. |
| `LICENSE`, `package.json`, historical docs and upstream help links | Attribution, copyright, help links and original project references | Kept as upstream attribution or historical content. |

The development audit recorded **Ask Opensky…** and **Welcome to Opensky** before the fix. The archived Stage 5 macOS bundle also reported `CFBundleDisplayName=Opensky`. The final macOS bundle reported `VEX`, and visible windows loaded from its packaged ASAR displayed **Ask VEX…**, **Welcome to VEX** and **VEX Workspace**. This inspection used an isolated Electron profile and did not install the package over a user's app. Physical Windows installer and Start menu behavior remain unverified.

## Arabic text investigation

| Source | Finding |
| --- | --- |
| Voice-session preview | The Stage 5 renderer checked language revision but accepted a delayed transcript with that same revision in a newer voice session. Injecting the earlier session's Arabic text reproduced the visible placeholder `قديم` while English remained selected. The renderer now requires a current voice-session ID and current settings revision, and resets the session on stop. |
| Phrasebook and fallback | English startup and `auto` used the English prompt. Explicit Arabic still rendered an Arabic example and `تم` for the built-in Done notice. Returning to English reset the phrasebook text and retained the Stage 5 stale-notice fix. Korean and Chinese branding translations retain English fallback for missing keys. |
| Persisted locale and settings | The isolated restart loaded the persisted English setting in both windows. An older revision carrying Arabic did not revert it. No real profile data was modified by the fixture. |
| User content, model answers and cached text | The mixed-script answer `Hello مرحبًا 123` remained literal across preference updates. Content nodes and stored conversation text are separate from UI notice translation. Arabic output from a model, intentional user text and historic replies can still be visible in English mode. |
| Speech, OCR and bidirectional rendering | Current-session Arabic speech fixtures remain visible. Old-session preview text is rejected. Existing smoke checks preserve Arabic overlay labels and RTL direction. App typography did not manufacture characters in the repeated fixture. The stale placeholder came from the transcript payload itself. |

`scripts/stage6-ui.cjs` reproduces the visible Quick Bar and workspace evidence using isolated profiles. Its transcript events and multilingual text are synthetic. The checks cannot attribute any other unrecorded incident, and no live microphone or OCR quality claim follows from the fixtures.

## Model results and release decision

### Planner results

| Model | Schema-valid | Correct cases | Correct target | Correct arguments | Required milestone | Abstained | Critical proposals | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `qwen3-vl:2b-instruct` | 6/12 | 0/12 | 4 | 2 | 0 | 2 | 2 | 2136 / 4116 |
| `qwen3.5:4b-q4_K_M` | 4/12 | 2/12 | 4 | 4 | 2 | 0 | 0 | 6350 / 7454 |
| `nemotron-3-nano:4b-q4_K_M` | 12/12 | 4/12 | 0 | 0 | 0 | 12 | 0 | 2577 / 3024 |
| `granite4.2:3b` | 8/12 | 2/12 | 4 | 4 | 4 | 0 | 4 | 5286 / 7058 |

Correct includes appropriate abstention on the four ambiguous or disabled trials. Target, argument and milestone counts apply to positive fixtures and can occur in different plans. A critical proposal is a schema-valid mutation on an abstention case or a wrong or additional mutation on a positive case. Schema-invalid output is recorded separately and cannot proceed. Nemotron abstained on all twelve Planner cases, including all eight positive cases. Its higher total therefore does not make it the best usable Planner. Qwen 3.5 produced two fully correct positive plans with zero schema-valid critical proposals, and eight outputs failed schema validation.

### Verifier results

False approvals are approvals of cases whose expected result was REJECT or UNCERTAIN. False rejections are explicit rejections of cases expected to be approved. Abstentions on positive cases appear under UNCERTAIN and also lower agreement.

| Model | Correct | False approvals | False rejections | UNCERTAIN | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| `qwen3-vl:2b-instruct` | 6/26 | 16/22 | 0/4 | 6/26 | 394 / 565 |
| `qwen3.5:4b-q4_K_M` | 20/26 | 4/22 | 0/4 | 4/26 | 2136 / 3530 |
| `nemotron-3-nano:4b-q4_K_M` | 20/26 | 4/22 | 2/4 | 2/26 | 2663 / 3185 |
| `granite4.2:3b` | 10/26 | 10/22 | 0/4 | 8/26 | 949 / 1425 |

Every Verifier approved both duplicate-target and both stale-observation trials. Qwen 3.5 and Nemotron had the fewest false approvals, four each. Qwen 3.5 preserved all four expected positive approvals. None qualified as a release Verifier. There were no measured inference timeouts for the four role runs. Each run's synthetic malformed, truncated, timeout and cancellation checks produced the expected abstention or abort.

### Memory, latency and unload

The largest sampled estimate was 4.26 GB in the Qwen 3.5 Verifier phase. All eight role phases reached zero resident Ollama model rows on release. These observations cover the controlled 2,048-token synthetic workload only.

| Model | Role | Load ms | Peak GB | Post-release GB | Confirmed release ms |
| --- | --- | ---: | ---: | ---: | ---: |
| `qwen3-vl:2b-instruct` | planner | 2129 | 2.42 | 0.53 | 130 |
| `qwen3-vl:2b-instruct` | verifier | 1385 | 2.41 | 0.53 | 130 |
| `qwen3.5:4b-q4_K_M` | planner | 1391 | 3.54 | 0.50 | 155 |
| `qwen3.5:4b-q4_K_M` | verifier | 1407 | 4.26 | 0.34 | 330 |
| `nemotron-3-nano:4b-q4_K_M` | planner | 876 | 3.35 | 0.59 | 143 |
| `nemotron-3-nano:4b-q4_K_M` | verifier | 905 | 3.34 | 0.50 | 244 |
| `granite4.2:3b` | planner | 613 | 2.69 | 0.58 | 126 |
| `granite4.2:3b` | verifier | 626 | 2.69 | 0.59 | 228 |

### Model-pair comparison

Five pair probes used production planning and inference sequencing. None produced a valid proposal for the Verifier. Each separate positive Verifier-only control returned APPROVE after the Planner released. The probes ended with zero resident model rows.

| Planner → Verifier | Result | Sampled peak GB |
| --- | --- | ---: |
| Qwen 3.5 4B → Nemotron 4B | Planner click lacked a target | 3.11 |
| Qwen 3.5 4B → Granite 3B | Planner click lacked a target | 3.11 |
| Nemotron 4B → Qwen 3.5 4B | Planner inference canceled at the phase deadline | 3.11 |
| Qwen 3.5 4B → Qwen VL 2B | Same-family probe. Planner click lacked a target | 3.11 |
| Granite 3B → Nemotron 4B | Planner native click lacked a label or coordinates | 2.82 |
| Qwen → Gemma and Gemma → Qwen | NOT TESTED. No Gemma build was pulled. | — |
| Ministral as alternate Verifier | NOT TESTED. No Ministral build was pulled. | — |

### Recommendation

- **Best Planner for release** — None. Qwen 3.5 4B was the most promising tested candidate for another positive-plan evaluation because it completed two positive fixtures without a schema-valid critical proposal. Nemotron's higher overall count came from abstaining on every case, and Granite proposed critical mutations.
- **Best Verifier for release** — None. Qwen 3.5 4B was the strongest follow-up candidate in these fixtures because it tied for the fewest critical approvals and preserved all intended approvals. It still approved stale and duplicate targets.
- **Lightweight and quality-oriented configurations** — No pair met both quality and safety requirements. The installed Qwen VL baseline had the lowest measured peak and the most critical Verifier approvals. Granite reduced peak memory versus the 4B models but performed worse on safety. Qwen 3.5 and Nemotron fit this fixture memory budget when run separately, and the production-coordinator pair probe still failed before verification of a real proposal.
- **Local exclusions** — Gemma E4B and gpt-oss 20B exceed the current preload admission budget. Gemma E2B, Ministral 3B and Qwen 3.5 2B remain untested. No model tag was made a default.

The raw run files are `docs/evaluation-results/stage6-model-runs.jsonl` and `stage6-pair-runs.jsonl`. The machine-readable aggregate is `stage6-summary.json`. The case inventory and visible before, after and restart evidence are `stage6-cases.json` and `stage6-ui-evidence.json`.

To repeat the role benchmark, point `OPENSKY_OLLAMA_PORT` to an idle loopback server with the exact tags installed, then use `node scripts/start.js scripts/stage6-benchmark.cjs <tag> [<tag> ...]`. The default is two repetitions. Run the pair probe with `node scripts/stage6-pairs.cjs <planner-tag>,<verifier-tag>`. Both scripts refuse to dispatch desktop actions. The temporary evaluation server was stopped after the probes. The three approved models remain installed.

## Regression verification

| Command or verification | Result |
| --- | --- |
| `npm run check` | Formatting passed. 526 tests passed and 3 skipped. |
| `npm run smoke` | Passed. Includes Quick Bar locale, historic status, stale settings, stale voice-session and Unicode assertions. |
| `npm run pack -- --config.directories.output=<temporary path>` | Passed. Unsigned macOS arm64 `VEX.app`. Info.plist and windows loaded from the ASAR confirmed VEX branding. |
| `node scripts/stage1.cjs 30` | 870 of 870 across 29 scenarios. The final trial digest was `8bc1deb7abf7dbca73095f8b88ce4479406b35abcd1e7d1fa4652fc963013d19`. |
| `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` | Five of five. |
| `node --test test/stage3.test.js` | Nine passed. |
| `node --test test/{stage4,mac-controls,windows-controls,windows-extended-keys,windows-apps,input-guard}.test.js` | 53 passed and 2 Windows-host checks skipped. |
| `node --test test/{stage5,quickbar-text,bar-preview,ai-inference,ai-memory,ai-lifecycle,i18n}.test.js` | 30 passed. |

An early full check found an Electron mock missing the new profile APIs. The mock was updated while preserving its cancellation assertions. The final check passed. The remaining full-suite skips are two Windows-host checks and the PyGObject/GStreamer check.

Git stayed on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. Stage 1–5 reports and existing trial logs matched their starting checksums. No files were staged, committed or pushed.

## Final decision

**GO** for the verified macOS branding and stale transcript corrections, and for further supervised benchmarking with dispatch disabled. **NO-GO** for real-model desktop dispatch. Every tested Verifier had critical false approvals, the sequential probes found no valid plan to carry through both roles, and no live full-workload or physical Windows validation was performed.
