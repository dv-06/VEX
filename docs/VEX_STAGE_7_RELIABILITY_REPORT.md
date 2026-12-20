# VEX Stage 7 reliability

## Result and scope

Stage 7 adds an evidence-grounded **evaluation-only** path. It has no executor, controller invocation or native input adapter. It does not install models or change the production planner, verifier, dispatch policy or configured defaults. Synthetic fixture observations are the authoritative source for this experiment. This is not a live observation integration.

## Stage 6 diagnosis

The per-failure ledger retains the original objective, observation, output, scoring and diagnosis category for every failed Stage 6 role case. It also retains the five original pair probes. [Stage 6 failure ledger](evaluation-results/stage7-stage6-diagnosis.json)

| Finding | Recorded evidence | Correction in the evaluation path |
| --- | --- | --- |
| Invalid or ungrounded Planner actions | Qwen 3.5 emitted only four schema-valid plans in twelve trials. Three production pair probes lacked a browser ref, query or role. Granite's pair probe lacked a native label or coordinates. | The model selects a supplied candidate ID. The harness compiles that exact action and checks the complete plan using the production validator. It does not infer coordinates or fill in missing target references. |
| Positive plans lost to abstention or missing outcome | Nemotron abstained on all Stage 6 Planner cases. Other raw plans omitted the required verifier step or matching outcome. | The fixture independently supplies the required visible milestone. Invalid choices and abstention remain separate outcomes. |
| Duplicate and stale approvals | Every model approved both stale and both duplicate cases. Stage 6 kept bounded context, but trusted the model to interpret target freshness and competing labels. | The harness compares authoritative scope at handoff and after verification. It vetoes duplicate semantic labels, duplicate IDs, unavailable targets and identity mismatch independent of the verdict. |
| Pair cancellation | One Nemotron Planner invocation recorded `Inference cancelled.` No validated plan reached the Verifier. The record does not identify the exact cancellation trigger. | The runner uses bounded role deadlines, confirms Ollama release and preserves cancellation and per-phase metadata. |
| Verifier-only controls | All five Stage 6 pair rows lacked a real validated handoff. Their positive controls reviewed separate fixture proposals. | Stage 7 records selection, review phase and the final review boundary separately. |

## Contract

The isolated module binds the original request and trusted fixture candidates to an observation ID, generation, timestamp, backend, platform, tab or window, frame, document, origin, URL and process scope where supplied. Target IDs are scoped to the observation, with enabled, visible, actionable and ambiguity checks. Cross-frame and cross-document duplicates are conservatively rejected. The candidate oracle belongs to the fixture, not the models. The Verifier receives the independently retained scope, competing targets, action arguments, risk and required outcome. It receives no Planner reasoning. This harness is scoped to synthetic evidence and must not be fed raw desktop snapshots or credentials.

The structured Verifier response contains a decision, evidence IDs, reason codes, explanation and missing evidence. Approval must cite the observation and target, report alignment and list no missing evidence. An invalid response fails closed. Sensitive cases stop at a user-approval requirement. The harness neither requests nor consumes a live approval token.

Both roles use the existing local inference manager at 2,048 context tokens, temperature 0 and a 25-second role deadline. Runtime residency is checked before handoff and after verification. The 5.5 GB warning and 6.4 GB hard thresholds remain unchanged.

## Deterministic and regression evidence

The dedicated tests exercised successful synthetic sequencing and repeated seven scope mutations and seven unavailable/duplicate observations three times each. Additional tests covered malformed and unreferenced approvals, abstention, cancellation, timeout, unload failure, unauthorized candidates, and missing milestones. No critical approval reached the evaluation boundary in these fixtures.

The full check passed 529 tests with three skips. The focused suite passed 59 with one skip. Stage 1 passed all 870 trials. Stage 2 passed five browser rounds. Electron smoke, the Stage 6 isolated branding and Quick Bar fixture, and unsigned macOS packaging passed. Windows-host and live-workload validation remain pending.

## Real model measurements

All four installed models selected the correct grounded target in all three initial positive Planner trials per model. Qwen 3.5 4B, Nemotron 4B, Granite 4.2 3B and Qwen VL 2B each also made the correct selection in the follow-up. This measures candidate selection on a two-target fixture. It does not establish unconstrained planning quality.

All twelve initial proposals reached the Verifier role after confirmed Planner release. None reached the final review boundary. Nine Verifier calls completed inference with confirmed release and then failed verification processing. The three Qwen 3.5 Verifier calls failed before a completion record was emitted. The initial runner did not capture a finer validation reason. The follow-up restricted the evidence-reference vocabulary and recorded validation errors. The follow-up recorded one valid no-dispatch review for Nemotron Planner → Granite Verifier, one false rejection from Nemotron Verifier, one invalid Qwen VL evidence response, and one Qwen 3.5 abstention on the positive fixture. Both models recorded confirmed releases in all four follow-up runs. The per-run table is machine-readable. [Stage 7 model runs](evaluation-results/stage7-runs.json)

Peak sampled workload was approximately 3.11 GB. Initial successful inference phases recorded release checks of 63–110 ms. These estimates cover the Node evaluation process and Ollama, without Electron renderers or a live capture workload.

## Remaining scope and decision

The real runs rotated the four installed models through both roles on one shared positive fixture. They were paired runs, so they do not establish independent real-model rates for stale evidence, duplicate candidates, false approvals or other adversarial classes. Those cases were exercised through deterministic guards and fixtures. The requested full independent Stage 7 model benchmark, live target adapters and full-workload memory measurements remain pending. Stage 6 benchmarks were audited and preserved; they were not rerun under their old prompts.

**NO-GO under the Stage 7 acceptance criteria.** One of sixteen real probes completed the final review boundary. That success demonstrates a real sequential handoff in a narrow fixture. It does not establish reliability across independent role cases. Real-model desktop dispatch remains outside this evaluation. No models were downloaded, no default model configuration was changed, and no commits or pushes were made.
