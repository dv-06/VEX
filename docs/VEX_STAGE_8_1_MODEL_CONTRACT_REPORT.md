# VEX Stage 8.1 model contract

## Pre-implementation boundary map

| Boundary | Existing owner | Recorded failure or risk |
| --- | --- | --- |
| Model role selection | `app/ai/decision-coordinator.js` | Installed-tag and distinct-model checks already exist. Stage 8 selected catalog entries independently. |
| Planner prompt and parsing | `app/agent/planner.js`, `scripts/stage8-benchmark.cjs` | Stage 8 required a nested target argument and separately linked verification steps. Outputs used top-level refs, string steps or missing milestones. The schema follow-up still omitted the correct milestone link. |
| Action and milestone validation | `app/agent/action-schema.js`, `app/agent/outcome-monitor.js` | Runtime validation expects execution-plan shape. Stage 8 required models to reproduce that shape directly. Actual completion remains with the Outcome Monitor. |
| Observation and binding | `app/agent/observer.js`, `app/agent/action-lifecycle.js`, Stage 8 `bindReview` | Initial stale control lost its proposed generation on rebinding. The later fix preserved the two identities, but the real-model stale trial was never repeated. |
| Review evidence, prompt and parse | `app/ai/decision-coordinator.js`, `app/ai/evidence-evaluation.js` | Live and benchmark verdict formats differ. Stage 7 recorded nine successful Verifier inferences/releases followed by generic processing failures. Three runs lack a completion record, so their cause is unresolved. Stage 8 also collapsed schema and evidence-reference errors. |
| Inference, cancellation and release | `app/ai/inference.js`, `app/ai/model-lifecycle.js`, `app/ai/ollama-client.js` | The inference lock already spans release. Stage 8 confirmed zero residency after pilot attempts. Its runner lacked a common cancellation signal and recorded full model inputs and outputs. |
| Handoff and result recording | `app/agent/agent.js`, `scripts/stage8-benchmark.cjs`, `scripts/stage8-cases.cjs` | The positive report objective reached Planner inference, release and plan validation, then stopped before review. All 12 ordered pair probes stopped at that boundary. Stage 8 printed raw inference data before emitting pair results. |

Reviewed the Stage 5, 6, 7 and 8 reliability reports, the Stage 8 audit, repository instructions and cross-platform architecture. The Stage 8 data does not identify a release failure as the cause of the positive pair failures.

## Executive summary

**NO-GO.** The new evaluation contract carried all four Planner responses to independent review after confirmed unload. All four responses passed Planner contract validation, only one matched the fixture's expected action and outcome, and all four Verifier responses failed evidence-reference validation. The controlled pilot stopped after one positive objective and four distinct ordered pairs.

## Implementation

- `app/ai/model-contract.js` owns the version 1.0 wire contracts, parsers, strict validation, target binding and prompt construction. The existing action validator checks proposed parameters. The live Planner, Verifier, controller, approvals and Outcome Monitor retain their existing contracts pending qualification.
- `app/ai/contract-evaluation.js` runs the no-dispatch handoff. It checks cancellation, confirms idle residency even after failed inference, and re-reads binding before accepting an approval. Failed recording returns an explicit failure and an uncertain decision. App code owns the evaluation contract, with no live caller or input adapter.
- `scripts/stage81-pilot.cjs` verifies exact local digests, uses the existing inference, memory and lifecycle managers, and writes structured rows. Only the evaluator checks the expected action and outcome. Raw prompts, responses, field values and reasoning are excluded from the new persisted results.
- `test/stage81.test.js` covers versioned responses, binding, references, abstention, timeouts, release failures, cancellation and recording.

The Planner emits `contract_version: "1.0"`, a `status` of `PROPOSED`, `ABSTAIN` or `CLARIFY`, and exactly one step for a proposal. Each step has a stable ID, supported browser action, independent target ref (null for navigation), action-specific arguments, and an expected visible-text or URL milestone. The single-step pilot supports click, navigation, text entry and option selection. Milestones are proposed future evidence. No completion is inferred from a proposal or review.

The Verifier emits `contract_version: "1.0"`, a decision of `APPROVE`, `REJECT` or `UNCERTAIN`, `evidence_ids`, and a bounded `reason_code`. Approval requires alignment and all independently supplied evidence IDs, each once. Scope, proposed and current target records, competing candidates, action risk and the proposed milestone are available for review. The observation projection omits values, screenshots and page body. Comparison covers observation identity and generation, browser scope, target uniqueness, availability and compatible roles. Sensitive actions and form submission stop at the approval boundary without consuming a token.

The inference manager already completes cleanup before it returns to callers. This implementation preserves that ordering and confirms zero residency before processing each response and starting the next role. Sanitized records distinguish inference, JSON parse, schema and evidence reference validation, binding, cancellation, release and recording. The Stage 7 generic error cannot be retrospectively resolved. In this pilot all four analogous failures were specifically `VERIFIER_EVIDENCE_REFERENCE_INVALID`. The retained, sanitized rows do not distinguish unknown references from repeated ones.

## Pilot results

| Planner → Verifier | Planner schema valid | Expected action and milestone | Accepted Verifier verdict |
| --- | --- | --- | --- |
| Qwen 3.5 → Nemotron | Yes | Yes | None |
| Nemotron → Granite | Yes | No | None |
| Granite → Qwen VL | Yes | No | None |
| Qwen VL → Qwen 3.5 | Yes | No | None |

There were 0/4 valid handoffs, 0 accepted approvals, 0 accepted rejections and 0 valid Verifier uncertainties. The four deterministic uncertain decisions are failed validations. These four positive probes cannot estimate real-model false-approval or false-rejection rates. The pilot was stopped before broader coverage.

| Exact installed tag | Verified digest |
| --- | --- |
| `qwen3.5:4b-q4_K_M` | `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04` |
| `nemotron-3-nano:4b-q4_K_M` | `6cc467f054393a55e98a74098abde0c762ffb6d1d8cd64becf30458f38886197` |
| `granite4.2:3b` | `40577dc168a3a9ad34e9a1234e0c2570be86097fa75a236d4574ae985705d3c4` |
| `qwen3-vl:2b-instruct` | `afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e` |

All eight roles confirmed zero resident models after release. Release took 76–107 ms. Standalone Node peak RSS was 36,673,488 bytes. Peak estimated Node + Ollama memory was 3,107,011,076 bytes for Planner phases and 3,113,124,036 bytes for Verifier phases. Post-release combined readings were 43,176,520–50,894,800 bytes after planning and 41,488,824–51,288,016 bytes after verification. This excludes Electron and live capture. The existing warning and hard limit remain 5,500,000,000 and 6,400,000,000 bytes respectively. The temporary server was stopped after the pilot. [Sanitized pilot evidence](evaluation-results/stage81-pilot.jsonl)

## Acceptance gates

| Gate | Result | Evidence |
| --- | --- | --- |
| Shared production and evaluation contract | FAIL | The new canonical contract is used by evaluation only. Live role paths retain their current interface. |
| Planner pilot contract validity | PASS | 4/4 schema-valid. Only 1/4 matched evaluator expectations. |
| Binding and separate identities | PASS | Correct synthetic binding and fail-closed rejection on tested changes. |
| Observable milestones | PASS | Explicit text/URL expectations and strict validation within the supported contract. |
| Strict Verifier contract | PASS | Deterministic contract checks passed. Real models returned invalid references. |
| Critical deterministic false approvals | PASS | 0/39 approvals reached the boundary after authoritative evidence changed. |
| Sufficient evidence references | PASS | Missing, unknown and duplicate references veto approval. |
| Model handoff | FAIL | 0/4, below 90%. |
| Structured failure reporting | PASS | Every pilot failure carried a boundary and reason code. |
| Unload and sequential residency | PASS | Eight releases verified. Pilot checked idle before each role. |
| No dispatch | PASS | The harness has no dispatch path and emitted zero dispatches. |

Untested scope includes the remaining eight ordered model pairs, repeated real-model positives and adversarial reviews, native and multi-step proposals, live production contract adoption, physical Windows parity, and integrated Electron/capture memory. Stage 8.1 stays evaluation-only. No model was installed or changed and no Git commit or push was made.

## Regression verification

| Command | Result |
| --- | --- |
| `npm run check` | PASS. Formatting and 538 tests passed, with three skips. The default sandbox blocked loopback fixtures. The final run with local socket access passed. |
| `node --test test/{stage3,stage4,stage5,stage7,stage8,stage81,ai-inference,ai-lifecycle,ai-memory,ai-ollama,i18n,quickbar-text}.test.js` | PASS. 58 tests. The five Stage 8.1 tests include 13 post-review evidence mutations repeated three times each and ten injected orchestration failures. |
| `node scripts/stage1.cjs 30` | PASS. All 870 records had `ok: true`. |
| `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` | PASS. Five browser rounds in one test case. |
| `npm run smoke` | PASS. |
| `node scripts/start.js scripts/stage6-ui.cjs` | PASS. Isolated branding, locale and stale transcript checks. |
| `CSC_IDENTITY_AUTO_DISCOVERY=false npm run pack -- --config.directories.output=/tmp/vex81-regressions.9VHJhR/build` | PASS. Unsigned macOS arm64 package. |
| `git diff --check` | PASS. |

The regression gate passed on macOS arm64 within the existing suite's platform and dependency skips. The pilot preceded a final tightening that rejects approval against an empty supplied evidence set, covered by the final deterministic suite. Every pilot review received a populated evidence set.
