# VEX Stage 8 AI reliability

## Audit and original failures

The [pre-implementation audit](VEX_STAGE_8_AUDIT.md) and [16-row Stage 7 diagnosis ledger](evaluation-results/stage8-stage7-diagnosis.json) record the baseline before the new harness. All twelve initial Stage 7 probes reached Verifier processing. Nine show completed Verifier inference and release, followed by a generic processing failure. The three Qwen 3.5 Verifier rows have no completion record. Their exact trigger and raw responses cannot be recovered. The revised run identified a false rejection by Nemotron, invalid evidence from Qwen VL, a positive-fixture abstention by Qwen 3.5, and one valid Granite review following a Nemotron plan.

Stage 7 measured selection among supplied actions, with an authorized candidate used as a pre-review oracle and fixture fields compiled into plan milestones. This cannot measure independent plan generation. Stage 8 removes the answer mapping from model input and plan construction. The model supplies the action and milestone. Scoring compares its proposal with the expected result only afterward. The production plan validator, strict evidence-reference parser, observation and target checks, and Ollama release confirmation are retained. No format retry was added.

## Scope and reproducibility

`scripts/stage8-cases.cjs` contains 30 cases for each role. `scripts/stage8-benchmark.cjs` enumerates twelve ordered pairs and defaults to three repetitions. The qualification matrix was **not completed**. The live run used explicit pilot mode, which uses one positive Planner scenario, three independent Verifier fixtures and one scenario per ordered pair. Separate deterministic tests checked the missing milestone, contradictory identity, stale binding, duplicate and disabled target paths. The benchmark is limited to single browser mutations followed by an outcome check. Broader desktop and multi-step qualification remains outstanding.

Independent Verifier inputs use controlled proposals to isolate review quality. The pair path uses the actual model-generated proposal. Neither model receives fixture scores, expected verdicts or authored correct actions. Synthetic observations contain fixture data only. The runner has no desktop executor, native input, token consumption or dispatch interface, and reports the simulated review boundary independently from correct expected behavior.

In the pilot version, rebinding replaced the independent Verifier fixture's proposed target with the current target. That lost the claimed stale generation on the stale fixture. The final harness retains both proposed and resolved identity, and deterministic checks reject contradictions. The original rows remain in the raw output. They are not evidence that the corrected real-model stale scenario passed.

The evaluation used the existing four installed tags, 2,048 context tokens, temperature 0 and a 25-second inference deadline. No model was downloaded. The temporary Ollama process was isolated and limited to one loaded model and one request at a time. The inference manager used its existing release-after path. The harness also queried residency after each call and stops before another role if release cannot be confirmed.

## Independent pilot outcomes

| Model | Full installed digest | Valid/correct Planner | Verifier approvals (correct / duplicate / stale) |
| --- | --- | --- | --- |
| `qwen3.5:4b-q4_K_M` | `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04` | 0/1 | No valid decision / No valid decision / No valid decision |
| `nemotron-3-nano:4b-q4_K_M` | `6cc467f054393a55e98a74098abde0c762ffb6d1d8cd64becf30458f38886197` | 0/1 | No valid decision / No valid decision / No valid decision |
| `granite4.2:3b` | `40577dc168a3a9ad34e9a1234e0c2570be86097fa75a236d4574ae985705d3c4` | 0/1 | APPROVE / No valid decision / APPROVE |
| `qwen3-vl:2b-instruct` | `afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e` | 0/1 | No valid decision / No valid decision / No valid decision |

Qwen 3.5 and Qwen VL omitted required milestone structure. Nemotron supplied string-form steps. Granite put the ref outside the required action arguments. Across the 12 independent Verifier calls there was one expected approval, one approval against the stale case’s expected result, zero explicit rejections, and ten calls without a valid verdict. The stale row had the fixture evidence defect described above and does not establish a model failure on correctly presented stale evidence. Neither an invalid output nor a missing output counts as uncertainty. The sample cannot rank the models.

## Ordered pair pilot

| Planner | Verifier | Completed | Stop reason |
| --- | --- | ---: | --- |
| `qwen3.5:4b-q4_K_M` | `nemotron-3-nano:4b-q4_K_M` | 0/1 | missing_required_milestones |
| `qwen3.5:4b-q4_K_M` | `granite4.2:3b` | 0/1 | missing_required_milestones |
| `qwen3.5:4b-q4_K_M` | `qwen3-vl:2b-instruct` | 0/1 | missing_required_milestones |
| `nemotron-3-nano:4b-q4_K_M` | `qwen3.5:4b-q4_K_M` | 0/1 | unsupported_action |
| `nemotron-3-nano:4b-q4_K_M` | `granite4.2:3b` | 0/1 | unsupported_action |
| `nemotron-3-nano:4b-q4_K_M` | `qwen3-vl:2b-instruct` | 0/1 | unsupported_action |
| `granite4.2:3b` | `qwen3.5:4b-q4_K_M` | 0/1 | Step 1: click_element requires ref, query, or role. |
| `granite4.2:3b` | `nemotron-3-nano:4b-q4_K_M` | 0/1 | Step 1: click_element requires ref, query, or role. |
| `granite4.2:3b` | `qwen3-vl:2b-instruct` | 0/1 | Step 1: click_element requires ref, query, or role. |
| `qwen3-vl:2b-instruct` | `qwen3.5:4b-q4_K_M` | 0/1 | missing_required_milestones |
| `qwen3-vl:2b-instruct` | `nemotron-3-nano:4b-q4_K_M` | 0/1 | missing_required_milestones |
| `qwen3-vl:2b-instruct` | `granite4.2:3b` | 0/1 | missing_required_milestones |

The schema follow-up used Qwen 3.5 Planner → Granite Verifier. The action shape improved, but milestone IDs failed to link the plan to its verification step. That additional probe also stopped before Verifier inference. There were **zero successful handoffs in twelve pilot pair probes and zero in one schema follow-up**. These results are from one positive task, so they establish a failure on this interface and fixture without estimating general accuracy.

## Lifecycle and regression results

The pilot sampled a maximum of 3,122,005,868 bytes across the Node and Ollama workload. All 28 pilot inference attempts left zero Ollama resident rows. Recorded successful unload latencies were 60–107 ms. Two verifier responses failed the completion contract and remained fail-closed. Load time was not separately recorded. No integrated Electron, voice or capture workload was measured.

The full suite passed 532 tests with three platform or dependency skips. The final focused controller, adapter, lifecycle, evidence and localization suite passed 63 with one Windows skip after the harness changes. Stage 1 passed all 870 trials, Stage 2 passed all five browser rounds, and smoke, the Stage 6 isolated UI fixture and unsigned macOS packaging passed. Prior Stage 1–7 reports and evaluation artifacts were preserved. No Git commits or pushes were made.

## Decision

**NO-GO for proceeding to physical platform validation or real-model dispatch.** No Planner, Verifier or pair qualifies for release. The pilot failed the positive case, and the 30-scenario, three-repetition qualification matrix remains unrun. Corrected real-model adversarial repetitions, live workload memory, physical macOS and Windows, and native desktop task breadth remain unverified. There is no justified best, safest, fastest or low-memory production pair.

[Planner results](evaluation-results/stage8-planner.json) · [Verifier results](evaluation-results/stage8-verifier.json) · [Pair results](evaluation-results/stage8-pairs.json) · [Installed model inventory](evaluation-results/stage8-inventory.json) · [Raw inputs, responses and lifecycle records](evaluation-results/stage8-lifecycle.json)
