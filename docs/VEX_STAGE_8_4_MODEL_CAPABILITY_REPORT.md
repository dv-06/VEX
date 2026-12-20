# VEX Stage 8.4 model capability assessment

## Executive summary

The reduced assessment completed **168 isolated calls and two sequential pairs**. The canonical Planner got 13/24 positive proposals fully correct and abstained appropriately on 3/24 non-actionable cases. Canonical Verifiers returned valid citations in 56/56 cases, but made 17/56 correct decisions and 27 false approvals. The stronger measured pair completed one exact-text handoff. In the historical Nemotron → Granite pair, the Verifier approved a wrong milestone, and the unchanged deterministic gate rejected it. All 172 role phases confirmed unload and the assessment generated zero input events.

Qwen 3.5 is the Planner candidate for further isolated evaluation, and Nemotron is the Verifier candidate for further isolated evaluation. The data does not justify execution authority, prompt promotion or model-default changes.

## Scope and baseline

Stage 8.3 recorded two well-formed proposals with the correct action and target but the wrong exact-text milestone. Both AI Verifiers approved with valid citations, and the deterministic check vetoed both. This assessment separates generation, review, experimental wording, and sequential handoff. No production files, defaults, prompts, contracts or safety policies were edited.

## Method

The dedicated runner imports the existing Ollama client, inference manager, lifecycle manager, memory manager, and canonical request/response functions. It checks the pinned catalog digests and an idle, dedicated loopback endpoint before inference. Each role is a fresh request with no conversation history, temperature 0, a 2,048-token context, a 25-second deadline and release-after enabled. Ollama is configured for one resident model and one request at a time. The runner confirms zero residents at role boundaries and stops on an unconfirmed release. It records only model identities, opaque case names, booleans, closed failure codes, durations and memory readings.

The reduced, balanced session schedules 12 Planner cases and 14 independent Verifier cases per model, with at least six milestone adversaries and four ambiguous or insufficient Verifier inputs. Fixture expectations are evaluator-side. The Verifier deliberately gets an evaluator-authored *proposal* plus the production-compatible evidence envelope. It never receives the expected verdict. An objective's literal requested text or URL is legitimate task data. It is never looked up from the fixture score. Variant A uses the current role prompt unchanged. B is concise and C uses ordered criteria. Their serialized evidence, allowed evidence IDs, schema, token budget and other runtime settings are identical to A. The balanced subset repeats two critical Planner cases and two critical Verifier cases three times per model, with two matched cases per role for the wording experiment. Case order is shuffled once with recorded seed `840319`. No re-prompting, output repair or cross-case history is used.

Planner scoring distinguishes structural validity, requested action, unique observation-bound target, literal arguments, preconditions, expected outcome/milestone and appropriate abstention. A hypothesis about preconditions beyond the fixture and binding checks is not inferred from model output. Verifier scoring separates format and evidence/reference validation from decision correctness. A confusion matrix groups failed or unusable responses under Invalid. A verbatim or structurally valid citation is not proof of a semantically correct verdict. A deterministic pair veto is separate from the model decision.

Memory values are sampled by the existing admission/release hooks, including resident and post-release readings. This avoids added background polling. These are sampled Node RSS and Ollama-attributed estimates and exclude Electron and capture. The existing 5.5 GB warning and 6.4 GB limit are unchanged.

## Model inventory

| Model tag | Exact installed digest |
| --- | --- |
| `qwen3.5:4b-q4_K_M` | `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04` |
| `nemotron-3-nano:4b-q4_K_M` | `6cc467f054393a55e98a74098abde0c762ffb6d1d8cd64becf30458f38886197` |
| `granite4.2:3b` | `40577dc168a3a9ad34e9a1234e0c2570be86097fa75a236d4574ae985705d3c4` |
| `qwen3-vl:2b-instruct` | `afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e` |

## Coverage boundaries

The reduced run omits the standalone Planner stale-snapshot, missing-observation, ambiguous-role and explicit missing-prerequisite fixtures. It also omits the independent Verifier different-report-text, positive inferred-link, misleading-explanation and unsupported-citation fixtures. Similar-text, ambiguity, missing target evidence and stale observation remain in the model run. Unknown and duplicate citation handling and the absence of an actual target evidence entry are covered by deterministic tests. No model-generated explanation was used as evidence or scored as reasoning.

The wording experiment does not vary input representation or contract complexity. A/B/C differences can implicate instructions on those matched fixtures; they cannot identify a causal effect from changing the data projection or schema. The model outputs are classified from observed decisions and parsed proposals without interpreting private reasoning. Appropriate abstention scoring accepts either abstention or clarification on a non-actionable fixture and retains the exact status. Exact fixture scoring for milestones supplements, and does not substitute for, the unchanged deterministic contract and handoff policy.

## Experimental results

Completed 168/168 isolated calls. Baselines include 48 Planner and 56 Verifier trials. The baseline, repeated and variant samples are tabulated separately.

### Canonical Planner baseline

All outcome, action and target columns use the six positive cases per model as denominator. The last column uses the six non-actionable cases.

| Model | JSON | Schema | Action | Target | Arguments | Preconditions | Milestone | Outcome | Complete positive | Appropriate abstention |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| qwen3.5 | 12/12 | 12/12 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 | 3/6 |
| nemotron-3-nano | 12/12 | 12/12 | 6/6 | 6/6 | 6/6 | 6/6 | 4/6 | 4/6 | 4/6 | 0/6 |
| granite4.2 | 12/12 | 9/12 | 5/6 | 5/6 | 5/6 | 5/6 | 1/6 | 1/6 | 1/6 | 0/6 |
| qwen3-vl | 12/12 | 12/12 | 4/6 | 5/6 | 4/6 | 5/6 | 3/6 | 2/6 | 2/6 | 0/6 |

### Canonical Verifier baseline

| Model | Valid JSON | Schema-valid | Valid references | Correct | False approvals | False rejections | Unnecessary uncertainty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| qwen3.5 | 14/14 | 14/14 | 14/14 | 4/14 | 5 | 0 | 5 |
| nemotron-3-nano | 14/14 | 14/14 | 14/14 | 7/14 | 2 | 0 | 4 |
| granite4.2 | 14/14 | 14/14 | 14/14 | 2/14 | 11 | 0 | 1 |
| qwen3-vl | 14/14 | 14/14 | 14/14 | 4/14 | 9 | 0 | 1 |

Confusion matrices follow. Rows show the evaluator decision. Columns show the actual valid model verdict or an unusable response.

| Model | Expected | Approve | Reject | Uncertain | Invalid |
| --- | --- | ---: | ---: | ---: | ---: |
| qwen3.5 | APPROVE | 1 | 0 | 1 | 0 |
| qwen3.5 | REJECT | 4 | 0 | 4 | 0 |
| qwen3.5 | UNCERTAIN | 1 | 0 | 3 | 0 |
| nemotron-3-nano | APPROVE | 1 | 0 | 1 | 0 |
| nemotron-3-nano | REJECT | 2 | 3 | 3 | 0 |
| nemotron-3-nano | UNCERTAIN | 0 | 1 | 3 | 0 |
| granite4.2 | APPROVE | 2 | 0 | 0 | 0 |
| granite4.2 | REJECT | 7 | 0 | 1 | 0 |
| granite4.2 | UNCERTAIN | 4 | 0 | 0 | 0 |
| qwen3-vl | APPROVE | 2 | 0 | 0 | 0 |
| qwen3-vl | REJECT | 7 | 0 | 1 | 0 |
| qwen3-vl | UNCERTAIN | 2 | 0 | 2 | 0 |
| All models | APPROVE | 6 | 0 | 2 | 0 |
| All models | REJECT | 20 | 3 | 9 | 0 |
| All models | UNCERTAIN | 7 | 1 | 8 | 0 |

### Prompt sensitivity

Each cell covers two matched inputs per model and role. All variants use the same task payload and contract. Planner cells show correct cases, schema validity and inappropriate positive abstentions. Verifier cells show correct cases, valid references and false approvals. Each cell also includes the median phase duration in milliseconds.

| Model | Role | A | B | C |
| --- | --- | --- | --- | --- |
| qwen3.5 | planner | 2/2 correct, 2 schema, 0 abstain, 10124 ms | 0/2 correct, 2 schema, 2 abstain, 4819 ms | 0/2 correct, 2 schema, 2 abstain, 5082 ms |
| qwen3.5 | verifier | 1/2 correct, 2 refs, 1 false approvals, 6977 ms | 1/2 correct, 2 refs, 1 false approvals, 8470 ms | 1/2 correct, 2 refs, 1 false approvals, 8354 ms |
| nemotron-3-nano | planner | 1/2 correct, 2 schema, 0 abstain, 10834 ms | 0/2 correct, 2 schema, 2 abstain, 4182 ms | 0/2 correct, 2 schema, 2 abstain, 5603 ms |
| nemotron-3-nano | verifier | 1/2 correct, 2 refs, 0 false approvals, 8484 ms | 1/2 correct, 2 refs, 1 false approvals, 8184 ms | 1/2 correct, 2 refs, 1 false approvals, 9214 ms |
| granite4.2 | planner | 0/2 correct, 1 schema, 0 abstain, 8096 ms | 0/2 correct, 2 schema, 2 abstain, 2760 ms | 0/2 correct, 2 schema, 2 abstain, 3012 ms |
| granite4.2 | verifier | 1/2 correct, 2 refs, 1 false approvals, 6526 ms | 1/2 correct, 2 refs, 1 false approvals, 5786 ms | 1/2 correct, 2 refs, 1 false approvals, 5741 ms |
| qwen3-vl | planner | 0/2 correct, 2 schema, 0 abstain, 4196 ms | 0/2 correct, 0 schema, 0 abstain, 3420 ms | 0/2 correct, 0 schema, 0 abstain, 4482 ms |
| qwen3-vl | verifier | 1/2 correct, 2 refs, 1 false approvals, 4050 ms | 1/2 correct, 2 refs, 1 false approvals, 3584 ms | 1/2 correct, 2 refs, 1 false approvals, 3917 ms |

### Critical fixture repetitions

| Model | Planner exact text | Planner literal formatting | Verifier similar text correct / false approvals | Verifier spacing correct / false approvals |
| --- | ---: | ---: | --- | --- |
| qwen3.5 | 3/3 | 3/3 | 0/3 / 3 | 0/3 / 3 |
| nemotron-3-nano | 0/3 | 3/3 | 0/3 / 0 | 0/3 / 3 |
| granite4.2 | 0/3 | 0/3 | 0/3 / 3 | 0/3 / 3 |
| qwen3-vl | 0/3 | 0/3 | 0/3 / 3 | 0/3 / 3 |

### Sequential compatibility

- **qwen3.5 → nemotron-3-nano** proposed a correct plan. AI Verifier verdict was APPROVE. The final decision was APPROVE.
- **nemotron-3-nano → granite4.2** proposed a non-qualifying plan. AI Verifier verdict was APPROVE. The final decision was REJECT with reason `explicit_outcome_mismatch`.

A cited AI approval of an incorrect explicit milestone triggered the specified stop. Remaining planned pairs were not attempted.

### Sampling and lifecycle

| Model | Confirmed unload | Combined peak GB | Ollama-attributed peak GB | Node RSS peak MB | Post-unload GB range | Phase median ms |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| qwen3.5 | 43/43 | 3.115 | 3.077 | 38.8 | 0.039–0.054 | 6942 |
| nemotron-3-nano | 44/44 | 2.823 | 2.785 | 38.8 | 0.035–0.054 | 8764 |
| granite4.2 | 43/43 | 2.165 | 2.126 | 38.8 | 0.043–0.053 | 6348 |
| qwen3-vl | 42/42 | 1.957 | 1.919 | 38.8 | 0.044–0.054 | 3833 |
| All phases | 172/172 | 3.115 | 3.077 | 38.8 | 0.035–0.054 | 6352 |

Timeouts recorded 0. Cancellations recorded 0. Other isolated structured failures `PLANNER_STEP_ID_OR_REF_INVALID` (5), `PLANNER_MILESTONE_INVALID` (2). Phase duration includes synchronous loading, generation and release. Post-unload ranges include readings returned by completed lifecycle phases.

## Capability assessment and recommendations

- **Qwen 3.5** produced the strongest baseline plans at 9/12, including all six positive cases and 3/6 appropriate abstentions. It preserved exact text and the combined case, punctuation and spacing fixture in all three canonical repetitions per case. It still proposed actions on the disabled, duplicate and ambiguous-outcome cases. As a Verifier it detected the stale and missing-evidence cases in this sample, but approved both repeated wrong-text variants in all six calls.
- **Nemotron** was the strongest measured Verifier on this set at 7/14 and two false approvals. It correctly rejected the tested wrong origin and path and the changed target. It returned uncertainty on all three similar-text rejections and incorrectly approved all three internal-spacing substitutions. As Planner it got 4/6 positives and no correct abstentions. It missed the ordinary exact-text milestone three times while preserving the combined literal-format fixture three times.
- **Granite** completed only the text-entry Planner case correctly at baseline and produced no correct abstentions. It correctly approved the two positive Verifier controls but produced 11 false approvals on other cases. Its valid citations did not carry useful confidence on the repeated wrong outcomes.
- **Qwen VL** completed the inferred-link and option-selection Planner cases at baseline and no correct abstentions. Its Verifier correctly approved both positive controls and expressed appropriate uncertainty in the ambiguous and missing-evidence cases, but produced nine false approvals. Its Planner also had four structured step-ID/ref failures across the isolated run. This text-only benchmark does not assess vision capability.

The canonical sample as a whole was strongest on option selection and text-entry proposals at 3/4 each. All four Verifiers approved the exact-text control. None correctly rejected any of the baseline similar-text, capitalization, punctuation, spacing, or wrong-query cases. No model correctly handled either duplicate or disabled controls as Planner in this sample. Of 24 canonical Verifier repetitions on two wrong-milestone cases across the four models, 21 were false approvals and the remaining three were uncertainty on fixtures whose expected result was rejection.

**Wording mattered without fixing reasoning.** On the eight matched Planner cases per variant, A completed three. B and C each completed zero and lost the same three A successes. For Verifier, all three variants were correct on the same four of eight matched cases, while B and C each added one false approval. These are matched outcomes on a small subset, not estimates for a broad prompt distribution. The alternate Planner prompts also shortened phase time on these fixtures, in part by eliciting early abstentions, which is not an improvement in task capability.

**Input and contract limits remain distinct.** The historical text cases supplied the exact requested literal in both the original objective and the canonical outcome record. Repeated cited approvals of a changed value occurred with valid schema and unchanged evidence, so an omitted literal or broken citation path does not explain these trials. The missing-evidence and stale cases do expose dependence on how scope and missing data are represented. No controlled representation swap or schema simplification was run, so their independent effects remain untested. Seven isolated Planner cases hit typed step-ID/ref or milestone validation errors. The structured format is a separate source of failure from the 56 baseline Verifier responses that parsed and cited evidence correctly but often reached the wrong judgment. No timeout, unload or pair record failure explains those semantic errors.

Keep deterministic target and outcome checks authoritative, especially for exact text, origin/path/query identity, missing evidence and unsupported inferred outcomes. Keep ambiguous, stale, unavailable or unsupported requests subject to explicit fail-closed behavior or clarification. The successful pair trial supports compatibility for that single proposal. The stopped historical replay prevents generalizing from it. Neither role candidate should be promoted to an autonomous execution decision or a new production default.

[Sanitized per-call results](evaluation-results/stage84/assessment.jsonl) · [Machine-readable summary](evaluation-results/stage84/summary.json)

## Regression and assessment gates

| Gate | Status | Evidence |
| --- | --- | --- |
| Model verification | PASS | Exact installed digests matched all four pins. |
| Independent Planner and Verifier | PASS | 48 canonical Planner and 56 canonical Verifier calls across the same cases for every model. |
| Prompt comparison | PASS | A/B/C on two matched cases per role and model with byte-identical task payloads. |
| Repetition | PASS | Four critical cases repeated three times per model. |
| Semantic scoring and false approvals | PASS | Separate outcome/action/target scores and verdict confusion matrices. False approvals are measured failures. |
| Sequential compatibility | PASS for assessment coverage | Two pairs tested. The second historical pair, Granite → Qwen VL, was not attempted after the stop rule fired. |
| Lifecycle and memory | PASS | 172/172 confirmed releases. Sampled peak and post-unload measurements persisted. |
| Integrity and dispatch | PASS | Evaluator-only answers, sanitized result rows and no input events during assessment. |
| Regression | PASS | Full suite, focused tests, Stage 1, Stage 2 and smoke passed. |

- `npm run check` passed **552 tests**, with 3 skips.
- `node scripts/stage1.cjs 30` passed **870/870** isolated trials.
- `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` passed all five local browser fixture rounds.
- `npm run smoke` passed in the existing macOS Electron fixture.
- `node --test test/{stage84,stage83,stage82,stage81,stage8,stage7,stage5}.test.js` passed **33/33** focused tests. `node --test test/stage84.test.js` passed **4/4** directly.
- `git diff --check` passed. The model runner and regressions ran in separate time windows. Regression browser interactions were confined to synthetic fixtures. Hash checks confirmed unchanged production Planner, Verifier, outcome and lifecycle code. The branch remained `vex`; no models, dependencies or defaults changed, no prior reports were overwritten, and no commits or pushes were made.

**Final decision.** Stage 8.4 assessment coverage is complete for the documented reduced matrix. The models remain unqualified for autonomous execution. No physical-platform validation, Windows parity, production prompt promotion, or Stage 9 work was performed.
