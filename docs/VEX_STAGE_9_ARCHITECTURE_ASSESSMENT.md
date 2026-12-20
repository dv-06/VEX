# VEX Stage 9 architecture assessment

## Decision

**GO to begin a bounded, offline, skill-first implementation. NO-GO for enabling autonomous execution, real-model dispatch, or claiming Windows parity.** Retain Electron, the managed browser, SQLite, the platform adapters and the existing safety controls. Give shared orchestration ownership of each effectful attempt. Use AI to interpret language, draft skill compositions and explain evidence. Permit a model review to recommend stopping or request clarification. Only deterministic policy, current target binding and any required user approval can authorize input. Only independently observed evidence can establish completion.

VEX is already partly hybrid. Its main liability is that guarded workflows and agent execution have separate entry paths, while some model-backed operations pay for two inference roles regardless of whether an objective check exists. A skill-first default reduces the amount of behavior that must be entrusted to a model. Preserve general-purpose operation through typed composition, inspect-and-preview, editable drafts, and explicit user takeover when an effect has no reliable proof.

## What the current system does

| Boundary | Existing implementation | Assessment |
| --- | --- | --- |
| Shell and entry points | [app/main.js](../app/main.js), Electron IPC, Quick Bar/workspace, AgentController and saved-workflow routing | Keep the shared UI. Audit every input route before declaring common policy coverage. |
| Planning and review | [AgentPlanner](../app/agent/planner.js), [DecisionCoordinator](../app/ai/decision-coordinator.js), [model contract](../app/ai/model-contract.js) | Structured and adaptive routes coexist. Managed browser planning has a shared canonical contract; native and generic fixed plans retain compatibility routes. Canonical Verifier syntax and evidence IDs do not establish semantic correctness. |
| Workflow replay | [workflows.js](../app/workflows.js), [Guard](../app/controls/guard.js), [workflow tests](../test/workflows.test.js) | Existing local definitions bind inputs and re-find named controls in scope, support waits and stop on uncertainty. Replay uses its own guard. These primitives are a source for the skill catalogue and coexist with the controller until equivalence is proven. |
| Authorization and recovery | [AgentController](../app/agent/agent.js), [AttemptJournal and EvidenceVerifier](../app/agent/action-lifecycle.js), [TaskStateManager](../app/agent/task-state.js) | The controller has single-use approval tokens bound to the attempt, context epoch, step and scope, durable dispatch intent and unresolved-attempt review. The journal currently uses a settings key with bounded recent records and unresolved records retained. Controller and lower-level native cleanup both matter. |
| Browser and native execution | [CapabilityRouter](../app/agent/capabilities.js), [AgentExecutor](../app/agent/executor.js), [browser CDP](../app/agent/browser-cdp.js), [platform worker](../app/controls/platform.js), [macOS](../app/controls/mac.js), [Windows](../app/controls/windows.js) | CDP binds element refs to a scoped snapshot and isolated managed session. Native adapters have separate focus and input constraints. Legacy filesystem/app operations still need a portability audit before expanding the catalogue. |
| Observation and outcomes | [AgentObserver](../app/agent/observer.js), [OutcomeMonitor](../app/agent/outcome-monitor.js), [outcome semantics](../app/agent/outcome-semantics.js) | Receipt, target evidence and completion are separate. Literal requested text and whole canonical URLs have deterministic checks on supported clauses. Unsupported semantic outcomes need clarification or an unresolved result. |
| Local inference and state | [InferenceManager](../app/ai/inference.js), [ModelLifecycleManager](../app/ai/model-lifecycle.js), [MemoryBudgetManager](../app/ai/memory-budget.js), [VexStore](../app/ai/store.js) | Serialized inference and confirmed unload are assets. SQLite already separates conversations, settings, tasks, steps and memory entries. This is a starting point for retention and access controls, rather than proof that those product controls are complete. |

## Evidence from Stages 1–8.4

| Stage | Evidence and design implication |
| --- | --- |
| [1](VEX_STAGE_1_RELIABILITY_REPORT.md) and [2](VEX_STAGE_2_RELIABILITY_REPORT.md) | 870 fixture trials and five browser rounds establish reproducible checks for binding and readback, including single submit. Synthetic DOM interactions cannot qualify live sites, redirects, custom controls or physical input. |
| [3](VEX_STAGE_3_RELIABILITY_REPORT.md) | Controller outcomes, approvals and unresolved attempts are architectural state. Keep one attempt identity and preserve uncertainty across restarts. |
| [4](VEX_STAGE_4_RELIABILITY_REPORT.md) | Platform guard tests exercise focus, cancellation and release logic. Device behavior, Windows packaging, secure desktop and mixed DPI remain qualification gaps. |
| [5](VEX_STAGE_5_RELIABILITY_REPORT.md) and [6](VEX_STAGE_6_MODEL_AND_UI_RELIABILITY_REPORT.md) | Sequential role loading, cancellation and localized/session-bound UI are useful. Distinct models and isolated memory samples did not qualify real dispatch. Keep uncertainty understandable in the Quick Bar. |
| [7](VEX_STAGE_7_RELIABILITY_REPORT.md) and [8](VEX_STAGE_8_AI_RELIABILITY_REPORT.md) | Stage 7's supplied action candidates and inserted milestones tested selection and handoff. Stage 8 removed the oracle and all 12 ordered pilot pairs stopped at Planner validation. A full qualification matrix was not run. |
| [8.1](VEX_STAGE_8_1_MODEL_CONTRACT_REPORT.md) and [8.2](VEX_STAGE_8_2_PRODUCTION_CONTRACT_REPORT.md) | Distinct phase errors and opaque evidence IDs improved observability and citation validity. Stage 8.2 still recorded two cited approvals of an incorrect milestone. |
| [8.3](VEX_STAGE_8_3_OUTCOME_SEMANTICS_REPORT.md) | Separate user requirement, model proposal and observed outcome. Deterministic exact checks blocked both reproduced incorrect approvals. |
| [8.4](VEX_STAGE_8_4_MODEL_CAPABILITY_REPORT.md) | Reduced matrix on four installed models. Planner had 13/24 complete positive plans and 3/24 appropriate abstentions. Verifiers cited valid evidence 56/56 and made 27 false approvals across those 56 cases. The tested pair pilot stopped after a deterministic veto. These observations describe those fixtures and models. |

The Stage 8.4 assertions remain independently inspectable in the [machine-readable assessment](evaluation-results/stage84/summary.json). Existing regression anchors include [controller tests](../test/stage3.test.js), [platform guard tests](../test/stage4.test.js), [browser fixtures](../test/browser-perception.test.js), [lifecycle tests](../test/ai-lifecycle.test.js), [outcome semantics tests](../test/stage83.test.js) and [role isolation tests](../test/stage84.test.js). Stage 9 used read-only inspection and did not run interactive tests.

## Alternative architectures

Scores are directional design judgments for a small team building VEX on the specified hardware. 5 is favorable. For model demand, memory and latency, 5 means lighter requirements. These are not benchmark measurements or a summed decision rule.

| Alternative | Reliability | Adaptability | General-purpose | Model demand | Memory | Latency | Recovery | Security | Maintainability | Cross-platform | Offline | Scale |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A. AI-centric execution and review | 1 | 5 | 5 | 1 | 2 | 2 | 1 | 1 | 2 | 2 | 1 | 3 |
| B. Broad hybrid with policy and known workflows | 4 | 4 | 4 | 3 | 3 | 3 | 4 | 4 | 3 | 4 | 3 | 4 |
| C. Skill-first hybrid with supervised adaptive proposals | 5 | 4 | 4 | 5 | 5 | 5 | 5 | 5 | 4 | 4 | 5 | 4 |
| D. Hierarchical AI decomposition with skill executor | 4 | 5 | 5 | 3 | 3 | 2 | 4 | 4 | 2 | 4 | 3 | 5 |
| E. Deterministic command palette and recorder | 5 | 2 | 2 | 5 | 5 | 5 | 5 | 5 | 4 | 4 | 5 | 3 |

A maximizes proposal breadth but pushes poorly measured semantic judgments into frequent control decisions. B keeps flexibility, though “known workflow” needs a boundary or the fallbacks gradually become a second execution engine. C gives the small team a testable unit and a useful offline mode. Its costs are catalogue ownership, skill-version compatibility and explicit refusals on unsupported effects. D helps with long-horizon planning after verified composition works. It adds calls, plan repair and recovery ownership, and is premature as the default. E is a practical first slice and evaluation control. It lacks language flexibility and unfamiliar-task composition as a final design.

Freefall provides a comparative native design at revision `67d375713405aab12cea4bc5eadab121d822af71`. App-scoped capture, focus-aware input cleanup and explicit unverified completion are useful reference points. Its separate platform clients and Python service would create integration, packaging and ownership work for shared VEX tasks and CDP. This assessment retains VEX and cites Freefall as a reference only. [Pinned Windows modes](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/clients/windows/README.md) · [Prior pinned source trace](FREEFALL_REVERSE_ENGINEERING_REPORT.md)

## Recommended component model

```mermaid
flowchart TD
    U[Quick Bar, Workspace, voice] --> I[Intent routing and clarification]
    I --> S[Versioned skills and workflows]
    I -. optional .-> M[Local model proposes typed intent or plan]
    M --> S
    S --> C[AgentController and attempt journal]
    C --> P[Policy, target binding and user approval]
    P --> X[CapabilityRouter and guarded platform adapters]
    X --> O[Fresh scoped observation]
    O --> V[OutcomeMonitor and typed evidence checks]
    V --> C
    C --> U
    C --> T[(Local task state)]
    I --> R[(Scoped user memory)]
    V -. optional interpretation of evidence .-> M
```

| Responsibility | Deterministic authority | AI contribution |
| --- | --- | --- |
| Understand the goal | Explicit command aliases, typed parameters, literal constraints, capability lookup | Interpret free language, propose mappings, ask one targeted clarification |
| Plan and compose | Validate skill versions, parameters, prerequisites, effects, loops and budgets | Draft a bounded composition or explain alternatives |
| Resolve a target | Current scoped identity, competing matches, availability and adapter preflight | Suggest candidates for review |
| Authorize and dispatch | Policy plus scoped approval where required, durable intent, adapter release obligations | Flag concerns. An AI approval has zero independent authority |
| Prove outcome | Fresh readback matched to typed postconditions and unchanged scope as required | Summarize evidence or flag a possible discrepancy. Unobservable outcomes remain unresolved |
| Recover and remember | Attempt journal, safe recovery states, scoped consent, retention and deletion | Suggest an explanation or a user-visible memory entry |

Retain the deterministic `EvidenceVerifier` as a guard and move toward explicit named policy findings behind its current interface. It presently checks a limited set of contradictions and target requirements. Keep the optional AI Verifier as advisory, with the ability to block a candidate in supervised review. A deterministic denial stays authoritative regardless of AI agreement. A model disagreement pauses or requests clarification. An invalid reply from a role required for that task cannot silently authorize it. Model-free skills can take a separately qualified deterministic path.

### Skills and workflows

Give each skill a stable ID and version, typed inputs and outputs, supported platform capabilities, risk/effects, observation requirements, preconditions, independent postconditions and timeout/recovery policy. The first catalogue can be a small CommonJS registry backed by existing validators, with deterministic discovery by command and capability. User workflows should pin skill versions, validate before saving and re-resolve targets at runtime. Preserve current saved definitions through a read-only compatibility adapter and a separately approved conversion path. Do not store reusable approvals or live refs in a workflow.

Begin with browser navigation to an explicit destination, known option selection with readback, and allowlisted read-only file listing. App launch can follow once executable handling and focus/readback are validated on both platforms. Typed composition carries values and explicit dependencies. A failed postcondition prevents dependent effects. Adaptive skills can search bounded observations for a unique supported control, with time and attempt limits. AI-generated workflows remain drafts pending validation and user review. Custom workflows use the same policy and skill catalogue, with no arbitrary code hooks. A future terminal skill should start with previewed structured command/argument lists, explicit project roots and read-only checks. Defer model-generated shell execution, bulk mutation and remote actions. Document reading and editing should favor scoped file or application APIs with previews and readback when supported.

Rollback is a property of a specific skill with a known inverse and checked preconditions. Prefer preview plus reversible operations. Never compensate for uncertain delivery by blindly replaying or running an inverse. Preserve recovery evidence and ask the user when the side effect cannot be independently reconciled.

## Execution and recovery

```mermaid
flowchart TD
    A[Instruction and intent] --> B[Acquire scoped observation]
    B --> C[Compile or select typed skill]
    C --> D[Validate prerequisites, policy and target]
    D --> E{Approval required}
    E -->|Yes| F[Single-use approval for this attempt]
    F --> G[Recheck scope, focus and cancellation]
    E -->|No| G
    G --> H[Persist dispatch intent]
    H --> I[Guarded execution and input release]
    I --> J[Fresh readback and outcome verification]
    J -->|Proved| K[Settle and continue]
    J -->|Unknown or interrupted delivery| L[Reconcile without replay]
    D -->|Ambiguous or unsupported| M[Clarify or show a preview]
    G -->|Scope changed| M
    L --> M
```

- An unfamiliar request starts with read-only inspection or a typed draft. Ambiguous candidates lead to a clarification or the user taking over. An unexpected page, document, window or process change invalidates the scope and previous approval. Replan only after a fresh observation and within a bounded budget.
- Malformed model output fails closed. The explicit offline command surface stays available. A model conflict with policy or observed evidence cannot authorize input. Missing outcome evidence leaves a partial or unresolved status.
- Once delivery might have occurred, record it as uncertain. Stop and takeover cancel pending work, invalidate approvals and release held input. A delivered event may be irreversible. On crash or restart reconcile unresolved journal entries with fresh readback and user review. A recovered task resumes from a proved safe checkpoint with fresh approvals.
- Treat page content, OCR, document text, model responses and imported workflows as untrusted data. Limit IPC senders and capability calls, isolate CDP and the managed profile, restrict local endpoints, and maintain allowlisted file roots and structured arguments. Minimize evidence on screen or disk, and do not include clipboard secrets, credentials or private reasoning in logs.

## Cross-platform, models, memory and product

**Platforms.** Keep shared orchestration and adapter-specific policy constraints. Define a capability response for observation quality, target IDs, focus/scope, delivery status, cancellation and release. macOS work covers AX and Quartz behavior, permission loss and app-window capture. Windows work covers UI Automation, native input release, elevated or secure-desktop denial, mixed-DPI mapping and packaged helper behavior. Evaluate Windows Graphics Capture as an adapter capability and measure its availability and cost through packaged fixtures before enabling it. Prefer semantic access; pixels support clarification where semantic evidence is insufficient. No parity inference from macOS fixtures. Validate real OS permission denial and recovery independently.

**Model strategy.** Use no model for explicit supported commands. Compare one optional model with role-specific calls against sequential distinct models on the same held-out tasks. Distinct weights provide a second opinion with correlated failure modes when both consume the same weak observation or objective. Independent readback is the stronger separation. Shortlist Qwen 3.5 for candidate generation and Nemotron for advisory review based on Stage 8.4. Keep verified unloading and one resident model, with no default changes. Route vision to explicit on-demand interpretation when structured evidence is inadequate, and gate local provider/backend experiments on cancellation, memory admission, structured response handling and unload parity. A larger local model experiment needs an explicit budget and demonstrated gain before any download.

**Memory.** Keep temporary observations, live handles, approval tokens and model prompts in task-scoped memory. Store a bounded recovery record of intent, scope references, status and receipt metadata in existing local state. Separate inspectable user-approved preferences, project-scoped context and reusable workflow definitions from operational records. Keep source provenance, purpose, retention and clear delete/export controls for persistent memory. Retrieve only task-relevant approved entries. Use file references and revisions where possible, with no automatic indexing of home folders, raw screen recordings or secret-bearing values. Keep SQLite and defer schema changes until retention, crash atomicity or query requirements justify them.

**Performance.** The M4 with 16 GB unified RAM and a 128 GB SSD has limited headroom for Electron, Brave, captures, local models, caches and packaging. Keep the 5.5 GB warning and 6.4 GB hard admission limits and measure precisely what accounting covers. Stage 8.4's 3.115 GB combined peak excludes the full application and capture. Measure packaged Electron, browser, workers, voice/capture and Ollama on the same run, including idle recovery, p50/p95 latency, model release, swap pressure, capture buffer size and SSD headroom. Avoid background inference, use event-driven observation and bounded on-demand frames, lazily load a model only for tasks that need it, and index project context only with permission. Track cancellation responsiveness separately from model latency.

**Product.** Show the next action, plain-language reason, scoped approval, progress and evidence or recovery state in the existing surfaces. Keep Pause, Stop and Take Over reachable throughout. Keep task history and reusable workflow management in the workspace. Voice uses the same gates and gives a visible confirmation for sensitive operations. Developer and Study modes curate tools and presentation without expanding granted authority. Useful model-free commands and workflows should be discoverable without a model picker.

## Incremental migration and validation

| Stage and ownership | Existing → proposed | Benefit and trade-off | Exit evidence |
| --- | --- | --- | --- |
| 9.1 Offline vertical slice | Retain controller, journal, Guard, Executor, CDP and OutcomeMonitor. Add a small versioned registry for the three first skills and a proposal-only route through the controller. Use existing approval and target checks. | Demonstrates offline usefulness and one attempt definition. Duplicate paths exist during migration. | No-model cold start, dry-run previews, deterministic fixture proof, no net increase in authority, no changed behavior on legacy routes. |
| 9.2 Workflow convergence | Adapt existing saved workflows to typed plans behind the same attempt boundary. Retire duplicated routing only after coverage confirms all callers and failure paths. | One recovery story. Saved definition compatibility and journaling order are regression risks. | Compare old/new route outcomes, inject failures at intent, dispatch, evidence and restart, exercise duplicate prevention, cancellation, release and single-use approval. |
| 9.3 Platform and packaged qualification | Refine capability descriptors across existing adapters. Add parity diagnostics and physical macOS/Windows exercises in controlled applications. | Predictable support boundaries. Some actions will remain unavailable depending on OS permissions. | Signed/packaged tests as applicable, UIA/AX, focus race, elevated denial, mixed DPI and capture evidence on each supported OS. |
| 9.4 Optional model assistance and persistence UX | Refactor the coordinator toward optional proposal and advisory review. Add inspectable retention controls using existing storage first. | Less load/unload overhead for routine tasks. Less apparent flexibility when proposals lack support. | Hold-out role tests separate syntax, action, target, literal preservation, abstention, false approval/rejection, uncertainty and multi-step results. Meter whole workload and cancellation/unload. |
| Later, after qualification | Consider hierarchical decomposition, larger model/backends, complex document editing, terminal effects and privileged integrations. | Broader tasks increase verification, support and abuse surface. | Explicit scope approval and separate product, safety and performance qualification. |

Major risks are dual-path authorization drift, wrong-target races after the final check, uncertain delivery across process boundaries, Windows-specific behavior, brittle outcome contracts, broad access through file/terminal integrations, unsafe retention of contextual data and full-workload memory pressure. Track each risk against an owned test and a fallback. Keep the first release scope narrow enough to verify each effect.

### Acceptance and final gate

**Beginning implementation** requires agreement on the first skill catalogue, the controller as attempt owner and the capability contract. Windows fixture and device access must be planned alongside macOS. Decide what operation is eligible for command-only supervised use, how legacy saved definitions are version-pinned, and how the user sees evidence and unresolved attempts.

**Supervised execution for a specific capability** requires all prior fixture regressions plus physical/packaged results on each supported OS, no forbidden or wrong-target dispatches in the adversarial qualification set, reliable Stop/takeover and input release, correctly scoped single-use approvals, readback from a fresh observation, restart fault injection and measured headroom. Set scenario counts and workload-specific latency targets before running the qualification. Require explicit approval before expanding tests to live targets. A fixture pass provides evidence only within the fixture boundaries.

**Any future autonomous tier** needs separate authorization and a limited capability/risk envelope, representative held-out multi-step runs, independent safety and policy review, longitudinal failure evidence, scope-denial and restart proof, and a measurable fail-closed response in every unresolved outcome class. Report denominators, confidence and untested scenarios. Neither zero observed failures on a small sample nor a model-generated approval proves safety.

The hybrid is preferable to relying on AI for verification. Use skill-first as the default and defer hierarchical planning. Retain Electron, CDP, SQLite, native identity and release guards, the controller/journal, OutcomeMonitor and memory lifecycle. The useful minimum is a conversational command surface with a few reliably observed skills, visible state, Stop and supervised recovery. General-purpose breadth comes from typed composition and optional AI drafts. Start with Stage 9.1. Defer autonomous operation, privilege elevation, arbitrary shell access, background screen polling, new model downloads, schema migrations and a platform rewrite.

## Inspection and workspace record

Reviewed the repository instructions, Stage 1–8.4 reports linked above, the Stage 8.4 sanitized summary, existing architecture decisions, the source and tests referenced in this report, and the pinned Freefall comparison. The report is the only Stage 9 workspace addition. Baseline on branch `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510` had 45 unstaged tracked modifications, 109 untracked files and no staged changes.

Final status on the same branch and HEAD had 45 unstaged tracked modifications, 110 untracked files and no staged changes. The report accounts for the one added entry. The tracked diff hash matched the baseline, and all 109 pre-existing untracked file checksums verified. No production source, prompts, models, defaults, dependencies, user data or permissions were modified. No commit or push was made.
