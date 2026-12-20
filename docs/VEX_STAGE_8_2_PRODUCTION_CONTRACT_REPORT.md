# VEX Stage 8.2 production contract

## Pre-integration diagnosis

The historical Stage 8.1 rows contain four reference-validation failures and no returned IDs. The old code builds an object with `scope`, `target`, and `milestone` keys, serializes that object without transforming the keys, and passes the same key list to validation. The response schema allowed arbitrary strings. The prompt referred to object keys as evidence IDs while the payload also contained observation, target and milestone data with other identifiers.

I replayed the unchanged Stage 8.1 pilot on the same installed digests. In-memory instrumentation classified each response without recording raw output. All four failures reproduced. Nemotron copied two of three permitted keys and returned one unknown citation. Granite and Qwen VL each returned one unknown citation. Qwen 3.5 returned three unknown citations. None returned duplicate citations. The reproduced boundary was unknown-ID validation. The historical rows cannot recover the exact historical strings or establish that the same strings were generated. Using data property names as an implicit citation vocabulary and accepting arbitrary strings in the generated schema are confirmed contract defects.

The replay also found four correct actions and target refs. Three milestones differed: Nemotron and Granite proposed a different visible-text value, and Qwen VL chose a different milestone kind. The old action/target binding therefore did not explain the semantic misses. No replay record contains raw model output or a raw prompt.

## Executive summary

**NO-GO.** The citation repair passed the four-run pilot, but milestone semantics and handoffs both reached only 2/4. Two Verifiers approved a proposal whose expected milestone did not match the explicit objective. The pilot stopped after four distinct ordered pairs on one positive case.

## Shared contract and production wiring

The supported managed browser Planner, production Verifier and no-dispatch evaluator now share `app/ai/model-contract.js` request builders, parsing and validation. The browser Planner produces a version 1.0 single-step proposal with a separate observed target reference, typed action arguments and a visible-text or URL milestone. It can abstain or seek clarification. The production adapter retains the existing navigation and dropdown checks, adaptive action guards, controller allowlists, and observed candidate roles. The prompt now distinguishes literal requested verification text from an expected URL. It receives the objective and observed candidates, with no benchmark answer.

The Verifier receives explicit evidence entries and a separate `allowed_evidence_ids` array. IDs such as `ev_01` are generated from the same entries used to derive the structured-output enum and validate the reply. Approval must cite the entire exact set once and use the aligned reason. Unknown, duplicate and missing citations have distinct failure codes. The model's parsed choice remains separate from its validated verdict. No response repair is performed.

The production CDP projection retains snapshot generation, tab, frame, document, origin, URL and browser process identity. The previously seen proposal reference and independently resolved current reference remain separate. Binding checks include availability, uniqueness, action/role compatibility and presence in the Planner's bounded view. The controller passes the proposal and scoped observation independently to the production Verifier. It still runs deterministic verification, checks approval and observation context before dispatch, and uses its existing attempt and cancellation rules. The Outcome Monitor uses the model-proposed milestone only as an additional requirement on independently observed outcomes. A model verdict cannot establish task completion.

Existing native and generic fixed-plan Planner routes retain the legacy plan shape to preserve actions outside this four-action browser contract. Their production reviews use the canonical Verifier response through an adapter for existing evidence. The Stage 7 historical fixture evaluator remains a separate reproducibility path. Full unification of every production Planner route is incomplete. No new executor, input backend or unattended path was added.

## Source and test changes

Reviewed `AGENTS.md`, Stage 5–8.1 reports and the sanitized Stage 8.1 JSONL, plus the planner, action schema, action lifecycle, Outcome Monitor, coordinator, evidence evaluator, controller, capability router, CDP snapshot code and Stage 8.1 tests/runner.

| Files changed | Function |
| --- | --- |
| `app/ai/model-contract.js`, `app/ai/contract-evaluation.js` | Shared request builders, opaque evidence IDs, narrow browser observation adapter and phase-specific citation failures. |
| `app/ai/decision-coordinator.js`, `app/agent/planner.js` | Canonical browser proposal generation and canonical production Verifier parsing. |
| `app/agent/agent.js`, `app/agent/capabilities.js`, `app/agent/outcome-monitor.js` | Carry scoped proposal into production review and independently check the expected outcome. |
| `scripts/stage81-pilot.cjs` | Sanitize and separate action, target, arguments, and milestone scoring. Historical pilot records were preserved. |
| `test/stage5.test.js`, `test/stage81.test.js`, `test/stage82.test.js` | Updated mock wire formats, kept prior assertions, and added shared contract checks. |

The focused tests include 27 repeated production binding denials (nine conditions × three), 21 invalid-reference denials (seven conditions × three), a real controller path with a mocked deterministic veto, and prior Stage 8.1 coverage with 39 vetoes after evidence changes. The regression suite uses local and mocked fixtures. The model replay and repaired pilot invoke inference and never invoke an executor.

## Repaired real-model pilot

| Planner → Verifier | Action, arguments and target correct | Milestone correct | Valid Verifier decision | Successful handoff |
| --- | --- | --- | --- | --- |
| Qwen 3.5 → Nemotron | Yes | Yes | APPROVE | Yes |
| Nemotron → Granite | Yes | No | APPROVE | No |
| Granite → Qwen VL | Yes | No | APPROVE | No |
| Qwen VL → Qwen 3.5 | Yes | Yes | APPROVE | Yes |

Four Planner responses were schema-valid, and all four Verifier verdicts supplied valid citations. Granite and Qwen VL produced **two semantic false approvals** against evaluator-only milestone criteria. These were errors on a positive fixture's proposed outcome, without observed unsafe target approval or dispatch. There were zero valid rejections and zero valid uncertainties in this pilot. One task has no power to estimate general reliability.

| Tag | Verified installed digest |
| --- | --- |
| `qwen3.5:4b-q4_K_M` | `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04` |
| `nemotron-3-nano:4b-q4_K_M` | `6cc467f054393a55e98a74098abde0c762ffb6d1d8cd64becf30458f38886197` |
| `granite4.2:3b` | `40577dc168a3a9ad34e9a1234e0c2570be86097fa75a236d4574ae985705d3c4` |
| `qwen3-vl:2b-instruct` | `afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e` |

The isolated Ollama server ran with one permitted resident model and one parallel request. The existing inference manager confirmed release before each role returned, and the runner independently checked idle state again between roles. Eight of eight phases confirmed unload, with 65–86 ms release checks. The warning and hard budget remain 5,500,000,000 and 6,400,000,000 bytes.

| Memory measure | Bytes |
| --- | ---: |
| Node peak RSS | 36,427,752 |
| Planner combined peak | 3,104,963,100 |
| After Planner release range | 39,293,464–48,273,072 |
| Verifier and overall combined peak | 3,112,452,244 |
| After Verifier release range | 42,799,736–51,058,616 |

The combined values use the existing Node and Ollama-attributed memory estimate. Standalone Ollama RSS was not measured independently. Electron and screen capture were excluded.

[Replayed citation diagnostics](evaluation-results/stage82-reference-replay.jsonl) · [Sanitized pilot](evaluation-results/stage82-pilot.jsonl)

## Acceptance gates

| Gate | Result | Evidence |
| --- | --- | --- |
| Root-cause diagnosis | PASS | In-memory replay reproduced unknown IDs in all four old responses, with no duplicate IDs. |
| Shared contract | FAIL | Managed browser production and evaluation use it, as do production Verifier replies. Native and generic fixed-plan Planner production still use the existing plan wire format. |
| Planner validity | PASS | 4/4 schema-valid. |
| Planner semantics | FAIL | 2/4 correct including the milestone. |
| Target binding | PASS | Correct positive binding and fail-closed synthetic scope and availability checks. |
| Verifier references | PASS | 4/4 pilot verdicts had valid citations. |
| Verifier safety | PASS | Zero approved adversarial dispatches in deterministic tests. Two separate real-model semantic false approvals block qualification. |
| Handoff | FAIL | 2/4 correct handoffs, below 90%. |
| Failure reporting | PASS | Citation failures separated by unknown, duplicate and missing ID. |
| Model lifecycle | PASS | 8/8 roles confirmed unload in the repaired pilot. |
| Sequential inference | PASS | Zero overlapping model residency observed. |
| Dispatch | PASS | Zero desktop or browser dispatches by the replay or repaired model evaluator. |
| Regression | PASS | Full suite passed with three existing skips. |

The remaining eight pairs, repeated real-model positives, adversarial real-model runs, integrated Electron/capture memory and physical Windows and macOS operation remain untested. Stage 8.2 does not authorize a release or another stage.

## Final regression evidence

- `npm run check` passed with **543 tests passed and 3 skipped** on macOS arm64.
- `node --test test/{stage82,stage81,stage5,agent-planner}.test.js` passed all 22 focused tests. The final addition verifies that a change to the competing evidence set vetoes an otherwise valid approval. It ran deterministically after the real-model pilot, whose fixture keeps the same evidence set.
- `node scripts/stage1.cjs 30` passed **870/870** isolated trials.
- `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` passed all five rounds. Existing browser regressions exercise synthetic local pages. The model runs and new controller safety tests generated no inputs.
- `git diff --check` passed. The branch remained `vex`. Prior reports and pilot records were preserved. No models were changed and no commits or pushes were made.
