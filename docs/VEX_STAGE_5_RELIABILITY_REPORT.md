# VEX Stage 5 reliability

19 December 2026 · macOS arm64 · branch `vex`

## Assessment and implementation

The existing Ollama client, inference manager, lifecycle manager and memory budget already supported one active inference and verified unloading through `/api/ps`. The agent already separated planning, deterministic verification, user approval and outcome monitoring. It lacked a configured second model and a role-aware decision coordinator. The Quick Bar already shared the main process language preference with the workspace. It formatted some status notices once and retained that formatted text after the preference changed.

The implementation reuses these components. The new `DecisionCoordinator` reads separate Planner and Verifier settings. It checks the installed local catalog and rejects identical tags or tags with the same digest. It supplies the existing Planner with a role-scoped inference function and sends the Verifier a bounded evidence record containing the original user objective, the action and arguments, observed target and scope, recent steps, risk and intended outcome. It excludes screenshots, field values and past action arguments.

| Area | Behavior |
| --- | --- |
| Planner | The local Planner generates validated structured plans and adaptive browser proposals. Existing deterministic browser goals, milestone rules and action guards remain in use. Model-driven initial navigation is bound to the requested destination. Dropdown proposals must match the uniquely observed control and requested option. |
| Verifier | The independent local model returns a strict JSON decision with one of `APPROVE`, `REJECT` or `UNCERTAIN`. Missing, malformed, truncated or timed-out responses cannot approve dispatch. |
| Controller | Approval from the model continues through deterministic verification and the existing user approval and dispatch gates. Native focus is checked again against the scope given to the Verifier. Browser actions retain live target and observation checks. The Outcome Monitor alone evaluates task evidence. |
| Disagreement | A pre-dispatch rejection allows one reconsideration using fresh evidence. A fixed plan can propose changed arguments for the same action with the original prerequisites and risk retained. Adaptive planning receives rejection feedback. The replacement requires a new verifier decision. Uncertainty, repeat rejection and uncertain delivery stop input. |
| Persistence | The existing SQLite settings and attempt journal hold model role configuration and per-attempt model IDs, decisions and timings. Raw prompts and verifier replies are excluded from the decision record. No migration was needed. |

Configure two installed, distinct local models in **Settings → AI Models → Desktop Agent Models**. Each role has separate model tag, context length, temperature and timeout settings. Quantization comes from the selected installed tag. Defaults are 2,048 context tokens, temperature 0 and 25,000 ms per inference phase. A missing role blocks agent dispatch. Chat and voice retain their own configuration.

## Sequential lifecycle and memory

The inference manager keeps its single-flight lock until each role's cleanup completes. It loads with the configured context, samples memory before generating, requests unload after success, cancellation or failure, verifies runtime residency, and samples again after release. An unconfirmed release or blocked memory budget abstains. Neither role uses an automatic download or concurrent inference. The 5,500,000,000-byte warning and 6,400,000,000-byte hard threshold remain unchanged.

The local model directory and temporary Ollama server exposed only `qwen3-vl:2b-instruct`, Q4_K_M, with catalog size 1,930,568,531 bytes. Neither role was assigned a user default. A real distinct-model pair could not be exercised. The read-only runtime evaluation used the installed model at 2,048 context tokens and temperature 0. It sent no desktop input.

| Single-role Planner measurement | First run | Revised prompt |
| --- | ---: | ---: |
| Load | 1,777 ms | 772 ms |
| Inference including preparation | 5,037 ms | 3,955 ms |
| Confirmed unload and post-release sampling | 83 ms | 57 ms |
| Peak estimated CLI and Ollama workload | 1,947,931,646 bytes | 1,946,326,014 bytes |
| Post-release estimate | 45,421,568 bytes | 44,766,208 bytes |
| Resident model rows after release | 0 | 0 |

The first real plan omitted the check required by its declared milestone. The revised prompt run produced a verification step without an ID. Both were correctly rejected, so the installed model scored 0 of 2 on this specific Planner fixture across the two runs. Fixture verdict tests measure routing and fail-closed behavior. They cannot estimate a real Verifier's false approvals, false rejections or uncertainty rate. The measured workload included the evaluation process and Ollama. It did not include an active Electron desktop session, capture, or two real roles, so it does not establish the 4–5 GB operating target or release readiness. API residency and process estimates describe what was sampled, without guaranteeing immediate physical reclamation.

The model evaluation command accepts a Planner tag and an optional distinct Verifier tag. It runs local fixture prompts without a desktop executor. [Evaluation script](../scripts/stage5-model-eval.cjs) · [Ollama API](https://github.com/ollama/ollama/blob/main/docs/api.md)

## Quick Bar localization

The reproduced fault was in `app/bar.js`'s answer/status element. In a real, visible Electron Quick Bar, the Arabic phrasebook rendered the built-in `Done` notice as `تم`. Switching the renderer's settings to English updated the placeholder, while the old answer still showed `تم`. The status had been localized into a final string and the language update only refreshed the hint. Earlier English defaults and shared preference saves could not re-render that already-formatted notice. A persisted explicit Arabic selection was a second, intentional source of Arabic in the placeholder and status. The two local app-profile names checked on this host both stored `auto`, with no separate saved locale. This check did not identify the originally reported live occurrence.

The renderer now keeps the source of phrasebook notices and re-renders them when language changes. Monotonic preference revisions reject older settings responses. Session identity and preference revision checks keep closed-session transcripts out of a newer Quick Bar. Static UI translation falls back to its shipped English text. User text, generated replies, transcripts and OCR labels retain their literal Unicode. The local model language rule follows the shared preference and automatic mode defaults to English when the request language is ambiguous.

The visible Quick Bar was checked through Electron's renderer on this Mac. Before the fix, an Arabic-to-English transition left `تم`. After the fix, the same transition displayed `Done`. An Arabic fixture profile still rendered the selected Arabic prompt and status. Two fresh English-profile launches displayed an English prompt and empty answer on startup. The smoke suite also exercised RTL overlay labels, mixed-script content, stale settings and old and current transcript channels, compact-bar open/close and the existing settings flows. This was renderer-level verification of the actual floating window with synthetic content. Live microphone and OCR output quality were outside that check.

To reproduce manually, select Arabic in the Quick Bar, run a local label action that displays the built-in completion notice, then select English in workspace settings and reopen the bar. Confirm the English hint and notice, or an empty response if the save ended the session. Type a literal Arabic label and verify that it remains intact. Relaunch with English persisted and check the initial hint again. The Electron regression additionally switches the renderer's language while retaining the notice so that a session reset cannot mask the original fault.

## Reliability checks

| Command | Result |
| --- | --- |
| `npm run check` | Prettier passed. 525 tests passed and 3 skipped. |
| `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` | Five of five rounds passed. |
| `node --test test/stage3.test.js` | Nine passed. |
| `node --test test/{stage4,mac-controls,windows-controls,windows-extended-keys,windows-apps,input-guard}.test.js` | 53 passed and 2 Windows-host checks skipped. |
| `node --test test/{stage5,stage3,agent-planner,ai-inference,ai-lifecycle,ai-ollama,ai-memory,i18n,quickbar-text,bar-preview}.test.js` | 50 passed. The verifier matrix repeated five rejection, uncertainty, invalid-output and deterministic-veto cases 30 times each. |
| `npm run smoke` | Passed, including the Quick Bar locale and Unicode regression. |
| `npm run pack -- --config.directories.output="$vex5_logs/verified-build"` | Passed. macOS arm64 output was unsigned and isolated from existing builds. |

An early check caught the legacy plain-string transcript contract, and an early smoke run caught a redundant settings refresh resetting the Korean test locale. Both were corrected and the existing assertions passed. The full suite skipped two Windows-host checks and one PyGObject/GStreamer check.

The final `node scripts/stage1.cjs 30` run passed 870 of 870 trials across 29 scenarios. It recorded 90 expected browser dispatches and 540 expected browser blocks. The controller fixtures recorded 30 completed, 90 partial, 90 blocked and 30 stopped as expected. The local ledger is `<temporary-directory>/verified-stage1.json` with SHA-256 `b579927e295ff4b1178fb04e906087bd91a2155e4f03c4344ec59913336c1e05`.

`git diff --check` passed. The staged diff is empty. Git remained on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. Stage 1–4 reports and existing trial evidence match their starting checksums. No commits or pushes were made.

## Release decision

**GO** for the Quick Bar correction and supervised architecture fixtures. **NO-GO** for enabling real-model agent dispatch in a release until two distinct installed models pass independent evaluation and combined Electron, Ollama and capture measurements. The single installed Planner failed the real validation fixture. Native macOS physical safety and Windows parity remain outside the evidence from this stage.
