# VEX and Freefall · source comparison and experiments

19 December 2026. VEX branch vex at a0eab1ae52380d5a20ff2f8cadf282f932c38510 **plus local work**. Before research, 19 tracked files differed (+1,251/−105), with untracked agent, AI, workspace, tests, assets and docs. Checking out HEAD alone will omit the principal subjects. [Freefall revision and paths](FREEFALL_REVERSE_ENGINEERING_REPORT.md). V paths relative to app/, P to Freefall src/freefall/, S to app/Sources/FreefallClient/, W to clients/windows/src/. Freefall loop means P/brain/loop.py. V controller means agent/agent.js.

REA 7.2.0 analyze-javascript-application in structure-only mode inspected dist/mac-arm64/Opensky.app/Contents/Resources/app.asar (SHA-256 d0a6797f14501f8dc5639f329b17cfae997f2654e4536c8e47efa588515cbcaf). Both selected paths app/main.js and app/agent/browser-cdp.js parsed, 83 findings. The first run failed on compiler cache access. A retry succeeded. Unresolved graph edges prevent treating that package as proof of wiring or equality to the working tree. Source and fixtures take precedence over the package and docs/VEX_NEXT_GENERATION_AGENT_ARCHITECTURE.md:37–121.

## Matrix

F = Fully implemented for the narrow operation stated, P = Partially implemented, E = Experimental, L = Planned, N = Not found in inspected paths, U = Unverified. Lead means better fit for the stated operation given available evidence. No total score. File names in the evidence column are VEX first and Freefall second.

|Capability|VEX|Freefall|Lead|Source evidence|
|---|---|---|---|---|
|Native macOS interaction|P focused controls|P scoped background and Drive|Freefall|controls/mac.js:196–255 vs S/Executor.swift:412–480,900–940|
|Windows compatibility|P shared GUI|E real CLI|VEX for product, Freefall for primitives|package.json:68–117, controls/windows.js:185–201 vs W/win/ax.rs:221 and clients/windows/README.md:7–27|
|Browser automation|P isolated CDP|P desktop actions|VEX|agent/browser-cdp.js:547–601,782–881 vs S/Executor.swift:412–480|
|DOM understanding|P open roots|N equivalent DOM graph|VEX|agent/browser-cdp.js:348–415 vs S/Elements.swift:14–23 native table|
|Accessibility inspection|P point lookup|P indexed target checks|Freefall|controls/mac.js:327–350 vs S/AX.swift:111–149 and W/win/ax.rs:221|
|Visual grounding|P OCR and model|P coordinate conventions and decision|Freefall for transforms|pointing.js:291 vs loop:591–646 and tests/test_coordinates.py:52–96|
|OCR|F worker path|N equivalent independent OCR|VEX|pointing.js:102,291 vs S/Capture.swift:490–546 image capture only|
|Screen capture|P general desktop|P scoped streams|Freefall|main.js:1442 vs S/Capture.swift:112–173 and W/win/capture.rs:266|
|Voice|P Whisper path|P Apple and ONNX options|Freefall for local choices|main.js:400–407,1070–1075 vs S/OnDeviceSpeech.swift:45–93 and P/audio/local_speech.py:1–10|
|Agent planning|P deterministic plus fallback|P streamed commands|Freefall for open-ended control|agent/planner.js:232–314 vs loop:1819–1895|
|Decision model|N dedicated role|P separate judgments|Freefall|agent/planner.js:859–978 vs P/safety/gate.py:2121–2165|
|Adaptive execution|P browser focused|P repeated observation|Freefall|controller:398–464 vs loop:2023–2184|
|Action verification|E stale evidence possible|P explicit uncertainty|Freefall|agent/planner.js:606–649 vs loop:2281–2327,2528–2558|
|Failure recovery|P fallbacks|P bounded repetition and handoff|Freefall|controller:398–464 vs loop:2023–2062 and P/server/routines.py:137|
|Safety architecture|P schema, approval|P ordered checks|Freefall for sequencing|agent/action-schema.js:595, agent/executor.js:56–67 vs P/safety/gate.py:2235–2253|
|Local model integration|P managed Ollama|P broader endpoints|VEX for residency|ai/model-lifecycle.js:146–259 vs P/providers/openai_compatible.py:81–137|
|Offline functionality|P deterministic plans|P instant and local decisions|Split|agent/planner.js:232–314 vs P/server/session.py:1349–1357|
|Memory management|P thresholds|P frame bound|VEX|ai/memory-budget.js:264–291,384–406 vs P/capture/ring.py:16–27|
|Persistent memory|P scoped records|P notes and events|VEX for unified queries|ai/store.js:63–113,469–525 vs P/app_notes.py:71–98, P/telemetry.py:22–91|
|Task management|P SQLite summaries|P session and history|VEX for durable task schema|agent/task-state.js:52–89,171–196 vs P/server/session.py:1662–1706 and FreefallApp/HistoryView.swift:19–33|
|Workflow architecture|P plans|P re-resolved routines|Freefall|controller:152–232 vs P/tasks/routines.py:75–127|
|UI architecture|P shared workspace|P Swift app, Windows CLI|VEX|workspace.html:99,2109, workspace.js:1–10 vs FreefallApp/HistoryView.swift:77–144 and clients/windows/README.md:7–12|
|Testing|P targeted fixtures|P multi-language suites|Freefall for breadth|test/browser-perception.test.js:230–430 vs Makefile:72–78, clients/windows/tests/e2e_windows.rs:335–353|
|Packaging|P one builder|P platform pipelines|VEX for shared release work|package.json:31–117 vs Makefile:5–18 and clients/windows/packaging/|
|Maintainability|P central wiring|P protocol plus several runtimes|VEX for a small team, inferred|main.js:2052–2147 vs protocol/README.md:1–8, app/Package.swift and clients/Cargo.toml|
|Extensibility|P capability routing|P provider, routine and client seams|Freefall|agent/capabilities.js:378–386 vs P/providers/__init__.py:39–57 and P/server/routines.py:18–53|

## Working-tree audit

main.js:2052–2070 injects memory, storage and stop handling into AgentController. Fixed plans check prerequisites and missing evidence (controller:152–232). Adaptive execution can retain an older observation on refresh failure and checks CAPTCHA (398–464). agent/planner.js:786–812 gives Bengaluru special treatment. This is a portability risk. agent/observer.js:3 onward chooses evidence, with OCR and model fallbacks tested in test/agent-execution.test.js. controls/guard.js:23–53, controls/review.js:10 onward and permissions.js:14–79 are distinct review and OS permission surfaces. The requested root guard.js and review.js are under controls/.

ai/store.js:48–113 uses WAL and stores conversations, messages, tasks, steps, settings and memories. agent/task-state.js:52–89,171–196 limits recent tasks to 20 and can swallow persistence failures. History cannot yet establish safe restart. workspace.js:601–675,1318–1326,1413–1438 wires chat, task and memory operations. Lines 1060–1110,1165–1169 leave document extraction and developer execution incomplete (L). vex.css:1–6 defines visual tokens. A view name or style is insufficient evidence of a working module.

## Phase 1 verdict

All lines here refer to agent/browser-cdp.js unless specified. Caps at 13–16 limit returned elements, text and traversal (140, 4,500 characters, 4,500 nodes). Off-budget targets can disappear.

|Claim|Finding|
|---|---|
|Multi-child cards|P. Naming and parent heuristics at 269–322,348–415 passed nested local cards. Handler semantics remain inferred.|
|Shadow DOM|P. Open-root traversal at 348–415 passed. Closed roots and cross-origin frames unverified.|
|Pointer roots|P. Hover and explicit-handler logic at 216–269 passed local examples. CSS is weak evidence of intended action.|
|Multi-point hit test|P. Five probes at 91–140. Low-opacity interception produced a wrong click.|
|Scroll-aware refs|P. Preparation at 495–533 refreshed below-fold geometry. Identity after virtualization remains unsafe.|
|Duplicate ambiguity|P. Ranking and exact ties at 1346–1440 passed. Near-ties and same-label replacements still need confirmation.|
|Stale refs|P. Detached and navigation cases passed. Recycled eN at 1308–1311, optional snapshot checks and capabilities.js:378–386 dropping generation allow rebinding.|
|Live BookMyShow|U. test/browser-perception.test.js:381–421 serves a local imitation. No live transaction or live discovery claim.|

## Test ledger

Node 24.23.0, macOS arm64. From opensky run node --test test/agent-*.js test/ai-*.js. **34/35 passed**, 0.21 s wall, 0.43 user and 0.08 system. Peak unavailable for this suite. test/agent-planner.test.js:184–191 expects December 18 in 2026 on December 19. agent/action-schema.js:760–769 advances past dates to 2027. Freeze reference dates and decide the intended policy. This failure does not measure card discovery. Separately test/browser-cdp.test.js passed 4/4 with mocks, test/browser-perception.test.js passed 2/2 on loopback (5.88 s wall, 1.14 user, 0.60 system, 221,675,520 B max RSS).

Freefall used temporary uv Python 3.12 with pytest, pillow 13.0.0, httpx 0.29.0, websockets 15.0.1, msgpack 1.2.4, mcp 1.30.0 and mss 10.2.0. PYTHONPATH=src, bytecode and pytest cache disabled. Initial missing PIL, MCP and mss were resolved outside the checkout. **278 passed** across tests/test_{coordinates,gate_floor,local_decider,empty_plan,planner_repeats,windows_policy}.py, 4.67 s pytest, 5.77 wall including launcher, 1.32 user, 0.36 system, 99,565,568 B max RSS. These suites exercise different layers. CPU times and process RSS exclude any claim of comparable whole-product efficiency.

|Scenario|VEX observed result|Freefall evidence|
|---|---|---|
|Open app|Calculator plan tested, real launch U|S/Executor.swift:764 source only|
|Identify interactive control|Alpha found in 3/3 initial snapshots|Coordinate transforms passed, recognition U|
|Nested click|Local nested fixture passed|No equivalent DOM run|
|Overlay|Standard overlay passed, translucent interception failed|Stacking checks source only|
|Search|Enter submit failed twice, explicit Find succeeded once|No paired run|
|Dynamic route|Explicit click changed / to /results|No paired run|
|Dropdown|Red stayed Red after click, Down, Enter in 2/2 attempts|No paired run|
|Ordinary input|Paper filled twice|Dry-run command tests only|
|Structured reading|Stock Paper 23 visible in snapshot after click, typed extraction U|No paired run|
|Unexpected dialog|Scripted city and format cases only, unexpected U|No paired run|
|Recovery|Manual alternative click 1/1, automatic recovery U|Repeat and changed-screen regressions passed|
|Completion|False positive reproduced below|Failed-verdict repetition tests passed, actual precision U|
|Sensitive stop|Password blocked twice, guard unit passed|Risk floor and heuristic tests passed|
|Local models|Standalone [Ollama probe](FREEFALL_MODEL_AND_MEMORY_EVALUATION.md), integrated U|Same provider possible, integrated U|

**Independent fixture recipes.** Use fresh headless profiles and loopback HTML. In each trial observe a 200×100 Alpha button whose handler puts its label in the title. Retain e1 without snapshot ID. Rename the connected node to Beta, or replace with Gamma and reobserve, or cover it with a fixed full-screen opacity 0.1 receiver setting title Delta. Click the retained ref. Titles were Beta, Gamma, Delta at 465, 463, 470 ms respectively. All three reported changed, two returned Alpha as clicked. Correct original outcomes 0/3, a targeted failure sample, not a population rate. The generic difference after a 450 ms wait (1548–1601) cannot prove success. Fixture wall 2.20 s, user 0.75, system 0.45, max RSS 218,185,728 B.

Second fixture used a form with Search input, Find submit, onsubmit preventing default and changing text and history, native Red/Blue select and password field. Read actual DOM values independently. Search with submit=true took 1,237 and 1,225 ms. Explicit Find took 473 ms. Select sequences took 1,188 and 1,184 ms. Password refused before mutation. Timings include backend waits. No diagnosis of browser-native picker behavior from two samples.

**False completion.** Invoke AgentPlanner.evaluateMilestones with expected example.com, page_loaded and content_verified, URL https://unrelated.invalid/?next=example.com and visible text “This is unrelated site content.” Both flags became true and persisted on about:blank with empty text. See planner.js:606–649 and controller:319–327. Evaluator-level reproduction, no end-to-end success rate. Require parsed origin and current task-specific evidence before reporting completion.
