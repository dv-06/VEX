# VEX Stage 8.3 outcome semantics

## Pre-implementation diagnosis

Both historical failures used the objective “Click the exact Open annual report control. Then verify that Annual Report Details appears.” The observed synthetic report page exposed similar annual/quarterly controls. Both Planners chose the correct click, ref `e1` and empty arguments. Nemotron → Granite and Granite → Qwen VL each proposed a visible-text milestone with a different value, then returned a valid cited APPROVE and reached the evaluation approval boundary. The Stage 8.2 result preserves the kind/value match flags and the accepted verdict, but excludes the exact incorrect strings and raw response. It cannot establish what the Verifier internally relied on.

The shared Verifier received the original objective, bound scope and target, and the model-supplied milestone. The deterministic path checked well-formedness, references, binding and risk. It never compared the literal outcome in the objective against the proposed milestone. That comparison existed only in the evaluator after approval. The model's valid citations did not establish that the milestone represented the objective.

Before implementation a controlled, no-dispatch reproduction substituted “Annual Report Summary” and “Annual Reports Details” as invented counterexamples with the original action and target. A valid cited mock APPROVE survived deterministic checks in both cases. These counterexamples reproduce the boundary and are not attributed to either historical model.

## Outcome contract and deterministic policy

The version 1.0 Planner wire shape remains a single action plus a typed milestone. The shared request builder separately includes a trusted interpretation of explicit conditions derived from the original objective. The Planner still supplies its own milestone. The review envelope retains the original objective, extracted requirement and provenance, model-proposed milestone as the interpretation, and the grounded observation separately. No step or milestone is synthesized from an evaluator answer. A successful review concerns the proposal only. The Outcome Monitor checks independent post-action evidence.

- **Explicit visible text.** Supported literal clauses use “verify that … appears” with an unambiguous terminal value. Quoted values preserve punctuation, case and internal spacing. The proposed text must have identical characters. Runtime evidence requires the literal substring in the later visible text and absent before the action, plus the preexisting same-target/fresh observation and action outcome checks. Free-form semantic descriptions and compound or unclear conditions are not treated as exact text.
- **Explicit URL.** A direct navigation to an absolute URL or a supported “verify that the URL is …” clause preserves the original URL separately. Comparison uses the complete canonical WHATWG HTTP(S) URL without user info. Host and default-port normalization follow the URL standard. Path, origin, query and fragment differences remain significant. A navigation proposal must target that same address. Runtime evidence requires that canonical address in a new browser observation and the existing navigation checks.
- **Inferred outcomes.** A bound navigation destination, matching observed link destination, or exact observed enabled option can ground inference. A link URL or option label is not declared explicitly requested solely because it appeared in an observation. The Outcome Monitor requires an observed address change or exact selected-option readback. Unsupported inferences and ambiguous requests remain uncertain.
- **Independent review.** The Verifier sees separate requested requirement and proposed milestone fields, with bound scope/action evidence. The opaque citation vocabulary is unchanged. A valid model decision and the deterministic assessment are recorded separately, and an explicit mismatch vetoes a cited approval. The shared post-review evidence recheck remains in place.

The parser is deliberately bounded. General natural-language outcome extraction, multi-condition outcome composition, and semantic completion descriptions remain outside deterministic support. Named destinations without an explicit URL can use the existing bounded navigation or link evidence and independent review as inferred outcomes. That distinction is retained rather than treating a site name as an exact URL.

## Production routes and compatibility

The managed browser `proposeNavigation` and `decideNextAction` paths use the same Planner builder as the evaluator. The managed dropdown path uses the same proposal and outcome envelope plus its existing exact-ref and option checks. The production `reviewDecision` caller uses the canonical response for both managed browser and compatibility routes. Browser review recomputes the assessment from the objective and current binding; it does not trust Planner reasoning. The controller records the independent model verdict separately when supplied and sends the expected milestone to the Outcome Monitor as a constraint. Existing deterministic and user-approval gates, CDP binding, Stop and takeover remain authoritative.

The production `createPlan` deterministic goal composer, legacy native and generic fixed-plan model producer, and fixed-plan `reviseStep` still use the existing runtime plan types and policy. The Verifier compatibility adapter does not retroactively claim explicit provenance for those milestones. Non-managed semantic browser fallback and historical Stage 7 evaluator fixtures remain compatibility paths. Full migration of legacy Planner routes is untested and was deliberately deferred to preserve native and generic action semantics.

Implementation changes are in `app/agent/outcome-semantics.js`, `app/ai/model-contract.js`, `app/ai/contract-evaluation.js`, `app/ai/decision-coordinator.js`, `app/agent/planner.js`, `app/agent/agent.js` and `app/agent/outcome-monitor.js`. The fixture runner remains `scripts/stage81-pilot.cjs` with a Stage 8.3 mode. The new tests are in `test/stage83.test.js`. An existing Stage 8.1 orchestration fixture now explicitly requests its existing expected outcome so the old sequencing assertions still reach review.

## Real-model pilot and stop

The exact local catalog digests below were verified before inference. The test ran the two historical pairs first on the original objective and then stopped at the failing gate. Qwen 3.5 was catalog-verified and did not run inference.

| Installed model tag | Exact digest |
| --- | --- |
| `qwen3.5:4b-q4_K_M` | `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04` |
| `nemotron-3-nano:4b-q4_K_M` | `6cc467f054393a55e98a74098abde0c762ffb6d1d8cd64becf30458f38886197` |
| `granite4.2:3b` | `40577dc168a3a9ad34e9a1234e0c2570be86097fa75a236d4574ae985705d3c4` |
| `qwen3-vl:2b-instruct` | `afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e` |

| Pair | Correct action and target | Correct milestone | Model verdict / citations | Deterministic result | Handoff |
| --- | --- | --- | --- | --- | --- |
| Nemotron → Granite | Yes | No | APPROVE / valid | REJECT, explicit value mismatch | Blocked |
| Granite → Qwen VL | Yes | No | APPROVE / valid | REJECT, explicit value mismatch | Blocked |

Planner schema validity was 2/2. Planner outcome accuracy, independent Verifier semantic accuracy and successful handoffs were each 0/2. Both incorrect milestone values were blocked before the simulated handoff. This measures the same two historical pair/fixture combinations and cannot estimate general model reliability. The additional real positive URL and selection fixtures and Verifier-only adversarial cases were not run. Raw strings and prompts were not persisted. The final deterministic refinement distinguishes `explicit_match` from `unresolved` on the interpretation rather than assigning the user's explicit provenance to a mismatching proposal. That refinement was tested with fixtures after the model pilot without expanding or repeating the failed pilot. [Sanitized pilot rows](evaluation-results/stage83-pilot.jsonl)

| Measurement | Result |
| --- | --- |
| Planner estimated combined peak | 2,813,485,842 bytes |
| Verifier estimated combined peak | 2,153,026,822 bytes |
| Overall estimated combined peak | 2,813,485,842 bytes |
| Node peak RSS | 29,938,752 bytes |
| Post-Planner combined estimates | 36,868,056–43,570,072 bytes |
| Post-Verifier combined estimates | 41,767,544–45,651,008 bytes |
| Unload | 4/4 confirmed, 64–92 ms |

The runner checked Ollama idle before each role and used the existing inference manager's release checks. The local server allowed a single resident model and was stopped after the pilot. Combined figures use the existing Node and Ollama-attributed estimates. Standalone Ollama RSS, Electron and screen capture were not measured. The 5,500,000,000-byte warning and 6,400,000,000-byte limit remain unchanged.

## Acceptance gates

| Gate | Result | Evidence |
| --- | --- | --- |
| Failure diagnosis | PASS | Wrong-value outcomes with valid citations reproduced the missing deterministic comparison. Historical raw strings remain unavailable. |
| Outcome provenance | PASS | Separate requirement and Planner interpretation with explicit match, inferred or unresolved provenance. |
| Exact requirements | PASS | Deterministic text and canonical URL preservation fixtures. The model accuracy gate is separate. |
| Milestone semantics | PASS | Defined supported comparisons, inference bases and observation requirements. |
| Planner validity | PASS | 2/2 schema-valid positive proposals. |
| Planner semantics | FAIL | 0/2 full matches. Both milestones changed the requested text. |
| Verifier semantics | FAIL | 0/2 correct decisions. Both models approved the explicit mismatch. |
| Critical deterministic false approvals | PASS | Zero across 24 repeated incorrect-milestone checks. |
| Evidence references | PASS | 2/2 pilot model verdicts had valid citations. |
| Deterministic checks | PASS | Both pilot mismatches were blocked. Fixtures also cover absent, ambiguous and unsupported outcomes. |
| Production integration | PASS | Shared contract for managed browser planning and all production AI Verifier responses, with a documented compatibility boundary for legacy fixed and native plans. Full native Planner migration remains untested. |
| Handoff | FAIL | 0/2 passed. |
| Lifecycle | PASS | 4/4 releases confirmed, with zero overlapping residency observed in the pilot. |
| Dispatch | PASS | Zero desktop or browser dispatches in the reproduction and Stage 8.3 model runs. |

**NO-GO.** The model semantics and handoff thresholds remain unmet. No physical platform validation, Windows parity, live dispatch or Stage 9 work was attempted.

## Regression evidence

- `npm run check` on the final tree passed with **548 tests passed and 3 skipped** on macOS arm64. An intermediate attempt missed a below-fold Avengers card in an existing HTTP/browser fixture. The serial rerun passed without changing the browser test or its assertions.
- `node --test test/{stage83,stage82,stage81,stage5}.test.js` passed 22 tests. The focused semantic stress check exercised four wrong milestones × three repetitions in each of evaluation and production review, for 24 deterministic vetoes of cited mock approvals. Separate checks cover absent milestones, wrong origins/paths/queries, contradictory bound link destinations, uncertain inferences, changed objectives, malformed/citation failures, cancellation and unsuccessful release.
- `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` passed all five rounds on synthetic local pages.
- `git diff --check` passed. No branches changed, no models or model settings changed and no commits or pushes were made. Earlier reports and pilot records were preserved.
- `node scripts/stage1.cjs 30` passed **870/870** on the serial rerun. The initial run passed 869/870. The `scroll` fixture at repetition 28 reported an unexpected verification despite a click receipt. Existing fixture assertions remained intact.

**Regression gate: PASS** on macOS arm64 within the existing three skips. The full suite and Stage 1 passed on the serial rerun, and Stage 2 passed all five rounds. The model pilot stayed no-dispatch. Browser interaction in the regression suite was confined to the existing synthetic fixtures.
