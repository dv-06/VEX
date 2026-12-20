# Foundation decision · proposed for approval

**Choose A. Continue VEX, keep Electron and the isolated browser, and redesign how actions are authorized and verified.** Borrow Freefall's native interaction and recovery ideas through VEX-owned interfaces. Do not fork Freefall or combine two running agents. No implementation authorized by this report.

This choice depends on the product requiring one macOS and Windows workspace, browser semantics, offline deterministic actions, durable tasks and strict memory controls. If the goal narrowed to macOS background control, Freefall would be the stronger starting point. If VEX were starting from a clean HEAD without the local files, the estimate would also change.

## Twelve decisions

1. **Is Freefall better as the foundation?** No for this product. Its Swift and Rust clients and Python brain already solve hard native problems. They leave a shared product UI, tightly managed browser, resource accounting and durable workflow integration to build.
2. **Continue independently?** Yes, conditional on a short reliability checkpoint. The [experiments](VEX_FREEFALL_COMPARISON.md) showed the current VEX executor can hit the wrong control and accept unrelated content. Continuing does not mean trusting it unattended.
3. **Where does VEX lead?** Browser DOM and target access, shared desktop shell, local task and conversation schema, and a starting resource governor. See app/agent/browser-cdp.js:348–415, app/main.js:2141–2147, app/ai/store.js:63–113 and app/ai/memory-budget.js:264–291.
4. **Where does Freefall lead?** App-scoped capture, indexed native targets, Windows primitives, ordered risk checks, routine handoff and explicit unverified completion. See [Freefall source trace](FREEFALL_REVERSE_ENGINEERING_REPORT.md), especially Executor.swift:900–940, win/ax.rs:221 and brain/loop.py:2528–2558.
5. **Fork Freefall?** No. Maintain a pinned research reference. Forking would make VEX responsible for upstream Python, Swift and Rust changes alongside browser and product integration. Reconsider if controlled native trials show a durable advantage that an adapter cannot reproduce economically.
6. **Retain CDP?** Yes. Keep launch, isolation and observation. Replace reusable unscoped references, opaque ranking decisions and generic change-as-success with current identity and verified outcomes.
7. **Retain Electron?** Yes for now. Measure full memory under realistic work before considering replacement. Move policy and task transitions outside UI handlers. Do not build a second Swift product UI.
8. **Move to Swift plus Python?** No. Use Swift only where macOS APIs warrant a worker. Prefer the existing Windows bridge until profiling justifies a compiled helper. Python may remain an optional research tool.
9. **Discard what?** Discard silent success on stale evidence, blind retries, location defaults masquerading as user choice, double provider paths and assumptions that logged tasks are resumable. Retire behavior only behind regression tests.
10. **Preserve what?** MIT and OpenSky attribution, user work, Escape and takeover, approval and privacy boundaries, isolated Brave, accessibility, existing schema and user data, test fixtures and one shared workspace.
11. **Least risky path?** Fix identity, verification, consent and persistence under deterministic fixtures first. Backport native design patterns in small steps, then measure model value. Fail closed when uncertain. See [roadmap](VEX_FREEFALL_INTEGRATION_ROADMAP.md).
12. **Effort?** The ranges below estimate one experienced full-time engineer with hardware access, including stabilization of a bounded cross-platform beta. They exclude full office editing, autonomous developer workflows, model training and broad production support.

## Cost and alternatives

|Option|Core and safety|Browser, UI and storage|Native and providers|Test and packaging|Total engineer-weeks|
|---|---:|---:|---:|---:|---:|
|A · VEX with internal redesign|3–5|3–5|5–9|3–5|14–24|
|B · Freefall foundation|4–7|9–15|5–9|5–9|23–40|
|C · VEX plus selected Freefall runtime components|5–9|4–7|6–10|5–9|20–35|
|D · new portable core and thin hosts|8–14|8–13|8–14|6–11|30–52|

These are planning assumptions, not measured velocity or line-count conversions. Ranges overlap. Re-estimate after a two-week reliability and platform probe. A Windows signing or device gap can extend calendar time.

**A** retains working browser discovery, SQLite, packaging and renderer integration. Its maintenance cost is untangling main-process wiring, separating policy from heuristics and keeping OS tests real. The biggest risk is a controller too coupled to retrofit. Introduce a verifier boundary before changing the planner.

**B** could extend Freefall's provider factory, mode negotiation and session dispatch. CDP would need a typed browser client or sidecar with navigation epochs, tab ownership and independent result messages. Existing CommonJS storage would need one authoritative service or a schema migration with compatible event IDs. A separate UI could consume the protocol, but would need history, task and approval synchronization. Retain native execution and parts of the brain, rewrite most product integration and bridge or port browser semantics. No defensible percentage follows from file counts.

**C** means actually operating or importing substantial Freefall components. A native-only worker could be viable if the executor can be cleanly detached from its session and gate. A literal Electron + Python + Swift/Rust combination adds lifecycle, serialization, update, failure and memory costs. Never maintain two approval authorities or two owners of input. Adopt concepts now. Consider runtime reuse only after a measured adapter trial.

**D** would place typed deterministic transitions, authorization and replay in a portable Rust library with thin hosts and one provider broker. It offers a strong boundary for future embedded use. Reworking IPC, UI integration, persistence and installers before resolving target correctness is hard to justify. Reconsider if measured Electron baseline prevents useful local inference even after isolation and lazy loading.

## Product boundary

Core includes typed natural language, model-free explicit commands, browser and desktop observation, typed actions, interruption, auditable outcomes, local task history, explicit memory controls, basic file metadata and text reading, and both platform adapters. Offer voice, complex document extraction, study tools, developer assistance, workflow authoring, embeddings and remote providers as opt-in modules using the same permission and resource controls.

The differentiator worth testing is an assistant that can move from a browser result to a desktop task, identify exactly what it acted on, preserve progress after interruption and say what remains unverified without uploading the screen. A larger feature menu will not compensate for a wrong click.
