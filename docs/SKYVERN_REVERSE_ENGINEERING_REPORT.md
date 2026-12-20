# Skyvern Deep Reverse-Engineering Report

**Target Repository:** `https://github.com/Skyvern-AI/skyvern`\
**Audited Commit:** `26f3d0527efdf14c5509e698e772abc61318bf9a`\
**License:** GNU Affero General Public License v3.0 (`AGPL-3.0`, verified in `LICENSE`, lines 1–661)\
**Target Comparison Baseline:** VEX (`<repo>`, branch `vex`, MIT)\
**Note on Scope:** All claims below trace directly to verified files, classes, functions, constants, and unit tests in the cloned Skyvern source tree unless explicitly labeled **Architectural Inference** or **Unknown**. Because Skyvern is licensed under `AGPL-3.0` and OpenSky/VEX is `MIT`, no Skyvern source code may be copied verbatim into VEX.

---

## 1. Executive Technical Summary

Skyvern is not a naive "screenshot-to-x,y-click" wrapper around an LLM. Its core reliability comes from **five tightly coupled engineering layers**:

1. **Dual-Engine Agent Runtime (`skyvern_v1` Step Engine vs. `skyvern_v3` Tool-Calling Loop)** dispatched by `ForgeAgent.execute_step` (`skyvern/forge/agent.py`), plus adapter paths for pure coordinate Computer-Use models (`openai_cua`, `anthropic_cua`, `ui_tars`).
2. **Dense, Browser-Side DOM + Visual Pointer-Root Extraction (`domUtils.js`, `tools.py`)** that handles Shadow DOM, cross-frame iframes, `:hover`-only `cursor: pointer` styles, flex card containers (`isDOMNodeRepresentDiv`), Flutter/Uno canvas semantics activation (`flutter_semantics.py`), and nested interactive card wrapping (`_WITH_POINTER_ROOTS_JS`).
3. **Escalating Click & Input Recovery (`chain_click`, `handle_input_text_action`)** combining DOM hit-target inspection (`elementsFromPoint`), blocker retargeting (`is_parent_of`, `is_sibling_of`), `<a href>` direct navigation, bounded random open-interval coordinate clicks, synthetic pointer/mouse JS event dispatch, Incremental `MutationObserver` typeahead detection, and batched stale-node remapping (`ActionAbort`).
4. **Verification-Gated Completion & Progress-Tracked Loop Prevention** (`complete_verify`, `check-user-goal`, `make_finish_tool` settle checks, `fail_fast/shadow.py`, `_PerceptionLedger`, `_ProgressLedger`, and `page_fingerprint`).
5. **Security & Replay Isolation** using placeholder secret tokenization (`placeholder_<4char>_<field>`), canary template diffing, `-webkit-text-security: disc` visual masking, `untrusted` Jinja prompt isolation (`BEGIN_UNTRUSTED_WEB_PAGE_DATA`), and Playwright `@skyvern.cached` replay with block/element AI fallback (`ScriptReviewer`).

---

## 2. Overall Architecture & Request Data Flow

### 2.1 Entry Layers & Application Topology

Skyvern separates execution across four primary subsystems:

- **HTTP / WebSocket Control Plane (`skyvern/forge/api_app.py`, `skyvern/forge/forge_app.py`):** FastAPI server mounting `SecurityHeadersMiddleware`, `RejectNulByteQueryMiddleware`, REST routes under `/workflows` and `/agents` (`register_agent_route_aliases`), SDK action endpoints (`skyvern/forge/sdk/routes/sdk.py`), and 3-channel CDP viewport streaming (`skyvern/forge/sdk/routes/streaming/`).
- **Public SDK (`skyvern/library/`):** User-facing `Skyvern` / `AsyncSkyvern` (`skyvern.py`), `SkyvernBrowser` (`skyvern_browser.py`), `SkyvernBrowserPage` (`skyvern_browser_page.py`), `AILocator` (`ai_locator.py`), and `SdkSkyvernPageAi` (`skyvern_browser_page_ai.py`) calling `/sdk/run_action` or local embedded ASGI server (`embedded_server_factory.py`).
- **Agent Orchestration (`skyvern/forge/agent.py`, `skyvern/forge/taskv3/`):** `ForgeAgent` runs step-by-step scrape/plan/execute/verify loops (`agent_step`) or delegates to the persistent multi-turn tool-calling agent (`run_task_v3_agent_loop`).
- **Browser Engine (`skyvern/webeye/`):** Playwright driver lifecycle (`browser_engine.py`, `browser_factory.py`), session state (`real_browser_state.py`), scraper (`scraper.py`, `scraped_page.py`, `domUtils.js`), and action handlers (`actions/handler.py`, `actions/parse_actions.py`, `dom_inspection.py`).
- **Persistence & Artifact Layer (`skyvern/forge/sdk/db/`, `skyvern/forge/sdk/artifact/`):** SQLAlchemy ORM backed by either PostgreSQL (`psycopg`/`asyncpg`, 360 migrations under `alembic/versions/`) or local SQLite (`sqlite+aiosqlite:///~/.skyvern/data.db` with `PRAGMA foreign_keys=ON`, WAL mode, `ensure_sqlite_schema()` / `upgrade_sqlite_schema()`, and `asyncio.Lock` write serialization in `AgentDB`).

```mermaid
flowchart LR
    Client["CLI / React UI / Skyvern SDK (SkyvernBrowserPage)"] --> FastAPI["FastAPI Control Plane (api_app.py / sdk.py)"]
    FastAPI --> Service["Task / Workflow Service (services/, workflow/service.py)"]
    Service --> Agent{"ForgeAgent.execute_step\n(forge/agent.py)"}
    Agent -->|RunEngine.skyvern_v1| StepLoop["agent_step()\nScrape -> Prompt -> Parse -> Act -> Verify"]
    Agent -->|RunEngine.skyvern_v3| V3Loop["run_task_v3_agent_loop()\nPersistent Tools (observe / look / click)"]
    Agent -->|run_with=code| ScriptRun["ScriptSkyvernPage + @skyvern.cached\n(AI Fallback on Selector Failure)"]
    StepLoop & V3Loop & ScriptRun --> Webeye["webeye: RealBrowserState + SkyvernFrame\n(Playwright + domUtils.js + chain_click)"]
    StepLoop & V3Loop --> LLM["LLMAPIHandlerFactory + LLMCaller\n(Primary / Secondary / Router / Ollama)"]
    Webeye --> Browser["Isolated Chromium Context / CDP"]
    Agent & Webeye --> Artifacts["StepArchiveAccumulator & AgentDB\n(SQLite aiosqlite or PostgreSQL)"]
```

### 2.2 Packaging, Dependencies & Licensing Reality (`pyproject.toml`, `LICENSE`)

| Concern | Verified Implementation (`pyproject.toml`, `LICENSE`) |
|---|---|
| **License** | `GNU AFFERO GENERAL PUBLIC LICENSE Version 3` (`AGPL-3.0`). Requires derivative works exposed over a network (or incorporated source) to disclose AGPL-3.0 source. |
| **Runtime** | Python `>=3.11.5,<3.15` managed by `hatchling` / `uv` (`uv.lock`). |
| **Core (`dependencies`)** | `python-dotenv`, `pydantic`, `pydantic-settings`, `cachetools`, `orjson`, `structlog`, `typer`, `click`, `httpx[socks]`, `rich`, `json5`, `pyyaml`. |
| **Local Extra (`local`)** | `"Forge-backed compatibility bridge"`: `fastapi`, `litellm>=1.85.0`, `playwright==1.61.0`, `sqlalchemy`, `alembic`, `aiosqlite`, `onepassword-sdk==0.4.1`, `pyotp`, `libcst`, `lark`, `cryptography`, `PyJWT`, OpenAI/Anthropic/Vertex/Azure/AWS SDKs. |
| **Server / Cloud (`server`, `cloud`)** | `uvicorn`, `psycopg`, `asyncpg`, `fastmcp`, `openai-agents`, `aioredlock`, `temporalio`, `redis`, hosted browsers (`anchorbrowser`, `browser-use-sdk`), OpenTelemetry, `fpdf2`, `xlsxwriter`. |

*Verified Note:* Exact transitive dependency licenses (e.g., proprietary/vendor SDKs like `onepassword-sdk` or `anchorbrowser`) were not audited beyond confirming `LICENSE` (`AGPL-3.0`) and `pyproject.toml` dependency groups.

---

## 3. Browser Automation Engine (`skyvern/webeye/`)

### 3.1 Browser Lifecycle, Engines & Isolation (`browser_engine.py`, `browser_factory.py`, `real_browser_state.py`)

- **Engine Registry (`skyvern/webeye/browser_engine.py`):**
  - Registers `playwright` (`STOCK_ENGINE_NAME`), `rustwright`, and attach-only raw flat-mode `skycdp` (`skyvern/webeye/skycdp/connection.py`, enabling `flatten=true` CDP sessions and `Runtime.enable`).
  - `_start_stock_driver()` wraps `async_playwright().start()` with `close_driver_connection_on_transport_loss(driver)` and `default_evaluate_to_main_world(driver)`.
- **Stealth & Profile Isolation (`browser_factory.py:898-966, 1447-1832`):**
  - `build_browser_args` launches `chromium-headful` (`1920x1080` default in `config.py:582-583`) with `--disable-blink-features=AutomationControlled`, `--disk-cache-size=1`, `ignore_default_args=["--enable-automation"]`, and `record_har_content="omit"`.
  - `_create_headful_chromium` / `_create_headless_chromium` create isolated temporary user-data directories (`make_run_temp_directory(prefix="skyvern_browser_")`) or restore saved encrypted profiles (`_retrieve_chromium_profile`), falling back cleanly to a fresh temp directory on `_is_browser_profile_corruption_error`.
  - CDP attach mode (`_connect_to_cdp_browser`) supports `X-Skyvern-Fresh-Context` (`FRESH_CONTEXT_HEADER`) to spawn an isolated `await browser.new_context(...)` incognito-like context rather than polluting an existing session.
- **Navigation Resilience (`real_browser_state.py`, `constants.py`):**
  - `get_or_create_page()` tracks `check_and_fix_state`, maintains tab pinning (`get_working_page()` honors `NEW_TAB`/`SWITCH_TAB` `__active_page` and skips `RECOVERABLE_BLANK_PAGE_URLS`), and separates transient proxy transport failures (`PROXY_TRANSPORT_NAV_MAX_BROWSER_DRAWS = 4`) from permanent URL/TLS errors (`PERMANENT_NAV_ERRORS`).

### 3.2 DOM Extraction & Frame Merging (`domUtils.js`, `scraper.py`, `scraped_page.py`, `utils/page.py`)

Instead of relying on Playwright's accessibility tree for core runs, Skyvern injects `skyvern/webeye/scraper/domUtils.js` inside an isolated closure (`_wrap_js_in_isolated_scope` in `utils/page.py:452-461`) using `_evaluate_with_navigation_recovery` (up to `_NAVIGATION_RECOVERY_MAX_ATTEMPTS = 4` automatic re-injections on navigation-induced `"Execution context was destroyed"`).

Key DOM extraction mechanics:
1. **Shadow DOM & Frames (`domUtils.js:2584`, `scraper.py:1101-1293`):**
   - `buildTreeFromBody` traverses up to `maxElementNumber = 15000` nodes in `buildElementTree`, recursing both light DOM (`getChildElements(el)`) and `el.shadowRoot` (recording `shadowHost = await ownUniqueId(shadowHostEle)`).
   - Child iframes are crawled via BFS over `get_all_children_frames` (skipping hidden/excluded frames) and grafted under their host `<iframe>`'s `"children"` matched by `SKYVERN_ID_ATTR = "unique_id"` (`framePrefix + 3-char base62 counter`).
2. **Visibility & CSS/Hover Awareness (`domUtils.js:476-596, 3483-3594`):**
   - `isElementVisible` checks native `checkVisibility()`, `visibility === "visible"`, CSS `clip`, `display: contents`, offscreen plugin classes (`select2-offscreen`), `<option>` parent state, and bounding-box dimensions (allowing `0x0` only for `:hover`-revealed or pseudo-element `::before`/`::after` cursor controls).
   - `getHoverStylesMap` walks stylesheet rules (fetching CORS stylesheets when needed) and Tailwind `hover:cursor-pointer` classes so elements whose `cursor: pointer` only triggers on `:hover` are still marked interactable.
3. **Rich Card & Widget Heuristics (`domUtils.js:1251-1474, 2527-2783`):**
   - `isInteractable` detects widget ARIA roles (`button`, `link`, `textbox`, `searchbox`, `combobox`, `option`, `menuitem*`, `tab`, `gridcell`, etc.), native controls, JS framework handlers (`onclick`, `jsaction`, `ng-click`, jQuery bindings), datepicker/DataTables/Kendo triggers, and `isHoverPointerElement` across `div`, `img`, `span`, `a`, `i`, `li`, `p`, `td`, `svg`, `h1-h4`, `*button*`, `*select*`.
   - Structural flex cards are retained via `isDOMNodeRepresentDiv` (`flex` `div` with >1 child), `<svg>` nodes set `keepAllAttr = true`, and text nodes up to `5000` chars remain attached.
4. **Open ARIA Popup Stabilization (`domUtils.js:772-964`, `scraper.py:956-961`):**
   - `getOpenAriaPopupTrigger` detects `[aria-expanded="true"]` triggers (`combobox` / `aria-haspopup`) whose `aria-controls`/`aria-owns` menu renders non-zero dimensions; scrolling pauses so transient portal dropdowns do not auto-collapse before clicking.
5. **Token-Budget Tree Compression (`scraper.py:1544-1666`, `scraped_page.py:408-572`, `prompt_engine.py:92-395`):**
   - Strips `data:` URLs and internal IDs (`trim_element_tree` keeps `unique_id` only on interactable/hover/disabled/readonly nodes via `_should_keep_unique_id`).
   - Escalates cleanly under token pressure (`DEFAULT_MAX_TOKENS = 100_000` → `build_economy_elements_tree()` dropping SVGs and hoisting `role="listbox"`/`"option"` nodes → `2/3` cut → `_trim_elements_to_fit` below `PROMPT_HARD_CEILING_TOKENS = 180_000`).

### 3.3 Accessibility Tree Usage vs. DOM (`flutter_semantics.py`, `browser_ops.py`)

- **Core `ForgeAgent` / Task v3:** Does **not** call Playwright's `page.accessibility.snapshot()` or `aria_snapshot()`. Instead it consumes semantic ARIA roles/labels directly inside the live DOM (`domUtils.js`), preserving layout context (`<div>`, `<span>`, `<img>`, nested cards) alongside ARIA metadata.
- **Canvas Accessibility Activation (`skyvern/webeye/utils/flutter_semantics.py`):** Explicitly clicks Flutter/Uno canvas placeholders (`flt-semantics-placeholder` / `canvas[aria-label]`) so canvas UIs materialize DOM `flt-semantics` nodes readable by `domUtils.js`.
- **CLI/MCP Utility (`skyvern/cli/core/browser_ops.py`):** Uses `aria_snapshot()` merged with DOM scans only for standalone CLI/MCP page-read commands.

---

## 4. Visual Grounding, Set-of-Marks (SoM) & Model Modes

Skyvern operates **three distinct grounding paradigms** across its subsystems — contradicting any assumption that all Skyvern runs are purely visual:

### 4.1 Step Engine (`skyvern_v1`): Unannotated Split Screenshots + DOM `unique_id`
- **Important Verified Finding (`agent.py:9468`, `scraper.py:487`, `test_scrolling_screenshots_skip_overlay.py`):** Client-side DOM bounding-box injection (`drawBoundingBoxes` using `QuadTreeNode` in `domUtils.js:2938-3192`) is **deprecated and hardwired `draw_boxes = False`** in `ForgeAgent._scrape_with_type`.
- Instead, `SkyvernFrame.take_split_screenshots` captures up to `MAX_NUM_SCREENSHOTS = 10` (`DEFAULT_MAX_SCREENSHOT_SCROLLS = 3`) overlapping viewport PNGs (`window.innerHeight - 200` scroll step), with a single raw CDP `Page.captureScreenshot` rescue if Playwright hangs on web fonts/animations (`test_screenshot_cdp_fallback.py`).
- **Vision vs. DOM-Only Gating (`SkyvernContext.llm_screenshots_enabled_for_prompt` in `skyvern_context.py:1179-1195`):**
  - `ENRICHED_TREE_NO_IMAGES`: omits screenshots (DOM-only).
  - `ENRICHED_TREE_NO_IMAGES_FALLBACK`: sends DOM-only on `retry_index == 0`, attaching screenshots only on retry (`retry_index > 0`) or vision-required prompts.

### 4.2 Task V3 (`skyvern_v3`): Text Digest First + On-Demand Server-Side PIL Set-of-Marks (`look`)
- **`observe` (`taskv3/tools.py:5756-5928`):** Returns a compact structured text digest indexing interactive elements (`ref=N`, `_public_ref` mapped to live Playwright `ElementHandle`s in `_observe_manifest`). Includes an optional scaled viewport screenshot injected via transient `st.pending_screenshots` for **1 turn only** (never retained in multi-turn `messages`).
- **Pointer-Root Card Normalization (`_WITH_POINTER_ROOTS_JS`, `taskv3/tools.py:2800-3130`):** Solves nested clickable cards: if a `cursor: pointer` wrapper contains semantic children (`<a href>`, `<button>`), it is classified as a `holder` so its center won't blindly trigger the inner button; a named control-free child stands in (`state.held`), inner icon buttons remain individually targetable (`state.icons`), and an `<a href>`-less anchor promotes its clickable card ancestor (`rootMissing`).
- **`look` Set-of-Marks Tool (`taskv3/tools.py:26120-26371`):** When DOM text alone is ambiguous, `look` enumerates up to `_LOOK_MAX_MARKS = 60` visible main-frame controls (`>= 4x4 px`), briefly stamps `data-tv3-look=n` to grab live `ElementHandle`s into `_look_manifest` (removing the DOM attribute immediately), renders **2px red bounding boxes `(255, 0, 0)` and numbered tags server-side in PIL** (`_annotate_screenshot`, scaled to `max_width=1024`), and executes `click(mark=N)` / `type(mark=N)` strictly through the bound `ElementHandle` (never unverified raw coordinates).

### 4.3 Pixel-Coordinate Computer-Use Models (`computer_use_agent.py`, `agent.py:8201-8559`)
- For OpenAI `computer_use_preview`, Anthropic `computer_20250124` / `computer_20251124`, and `UITarsLLMCaller`, Skyvern disables scroll-stitching (`max_screenshot_number=1, scroll=False`), resizes a single viewport capture to model patch geometry (up to `2576px` / `4784` 28px patches), and maps returned `(x, y)` coordinates to Playwright `left_mouse` / `keypress` / `scroll`.

---

## 5. Agent Planning, Loops, Core AI Primitives & Execution Safety

### 5.1 Dual Orchestration Loops

```mermaid
sequenceDiagram
    participant C as Caller / WorkflowBlock
    participant FA as ForgeAgent (agent.py)
    participant S as Scraper (domUtils.js)
    participant LLM as Primary / Secondary LLM
    participant H as ActionHandler (handler.py)

    C->>FA: execute_step(task, step)
    alt RunEngine == skyvern_v1
        FA->>S: _scrape_with_type() -> tree + optional split PNGs
        FA->>LLM: extract-action prompt (tree + action_history + untrusted fences)
        LLM-->>FA: JSON Action[] (click, input_text, select_option, extract, complete)
        FA->>H: _execute_step_actions() -> preflight_batch + chain_click / input
        H-->>FA: ActionResult (url/changed/committed_value/exception_type)
        par Parallel Verify & Speculate
            FA->>LLM: complete_verify / check-user-goal.j2
            FA->>LLM: _speculate_next_step_plan()
        end
    else RunEngine == skyvern_v3
        loop turns <= 80, tool_calls <= 300
            FA->>LLM: compact messages + transient 1-turn screenshot + tool schemas
            LLM-->>FA: tool call (observe / look / click(ref) / type(ref) / finish)
            FA->>H: execute tool + sample batch_fp_before vs batch_fp_after
            FA->>FA: PerceptionLedger / ActionLoopGuard / PageStateStall checks
        end
    end
```

### 5.2 Core AI Interaction Primitives (`skyvern/library/`, `real_skyvern_page_ai.py`)

Skyvern's SDK exposes four clean atomic AI primitives on `SkyvernPage` / `SkyvernBrowserPage` (plus Playwright fallback via `AILocator`):

| Primitive | Entry Method | Mechanism (`real_skyvern_page_ai.py` / `skyvern_page.py`) |
|---|---|---|
| **`act`** | `page.act(prompt)` (`real_skyvern_page_ai.py:1820`) | 2-stage mini-call: `"infer-action-type"` classifies `CLICK \| INPUT_TEXT \| UPLOAD_FILE \| SELECT_OPTION \| HOVER` → DOM scrape (`take_screenshots=False`) + targeted single-action prompt (`single-click-action`, etc.) → `ActionHandler`. |
| **`extract`** | `page.extract(prompt, schema)` (`skyvern_page.py:1667`) | Scrapes DOM + screenshots, runs `"extract-information"` via `EXTRACTION_LLM_API_HANDLER`, caches per run (`extraction_cache`), validates against Pydantic/JSON schema. |
| **`validate`** | `page.validate(prompt)` (`skyvern_page.py:1718`) | Wraps condition in a `ValidationBlock` (`max_steps_per_run=2`), calls `"decisive-criterion-validate"` → deterministic boolean `True` (`COMPLETE`) / `False` (`TERMINATE`). |
| **`prompt`** | `page.prompt(prompt, schema)` (`skyvern_page.py:3722`) | Page-free `TextPromptBlock` structured completion with schema retry validation (`text-prompt`). |
| **Selector + AI Fallback** | `page.click(..., ai="fallback")` & `AILocator` (`ai_locator.py`) | Attempts Playwright CSS selector first (with `Escape` overlay dismissal retry); if missing/failing, invokes `ai_click` / `ai_locate_element` (XPath fallback) and logs a `fallback_episode` for self-healing. |

---

## 6. Reliability, Verification & Recovery Engineering (`handler.py`, `taskv3/loop.py`, `shadow.py`)

### 6.1 Multi-Stage Click Escalation (`chain_click`, `handler.py:13587-13806`)
When clicking a `unique_id`, Skyvern does **not** perform a single blind center click:
1. Checks `domUtils.js:expectHitTarget` (`elementsFromPoint(center)` piercing shadow roots) to detect occluding elements (`blocking_element_id`).
2. `find_blocking_element` (`utils/dom.py:880-895`) inspects relationship: if blocker is a parent or sibling overlay (`is_parent_of` / `is_sibling_of`), runs `retarget_click` to the active wrapper/hit node.
3. If blocked with no tracked target on an `<a>`, navigates directly via `try_navigate_via_href`.
4. Otherwise escalates to bounded open-interval `coordinate_click` (non-edge point inside bounding box) and finally `_JS_CLICK_EVENT_SEQUENCE_JS` (`pointerdown`, `mousedown`, `pointerup`, `mouseup`, `element.click()`).

### 6.2 Dynamic Forms & Typeahead (`handle_input_text_action`)
- Chooses atomic `fill()` vs key-by-key sequential typing (`input_sequentially`) for comboboxes/location pickers, heals truncated inputs (`_heal_truncated_freetext_input`), and hooks an Incremental `MutationObserver` (`startGlobalIncrementalObserver`) so newly mounted autocomplete options trigger `sequentially_select_from_dropdown`.
- Records `ActionResult.committed_option` / `committed_value` and runs `field_commit` checks in Task v3 (`held_as`, `text_not_held`).

### 6.3 Stale Element Safety & Anti-Loop Guards
- **Fail-Closed Stale Batch Guard (`handler.py:7116-7215`, `test_stale_web_action_remap.py`):** Before dispatching later actions in a batch, `_refresh_stale_web_action_before_dispatch` checks main-frame continuity and identity anchors; if stale and unremappable, raises `ActionAbort` instead of clicking shifted indices.
- **No Unverified Completion:** `handle_complete_action` rejects unverified `CompleteAction` via `complete_verify` (`IllegitComplete`), while Task v3 `make_finish_tool` runs `page_fingerprint` settle delays (`0.7s`), download-in-flight checks, and verification blockers.
- **Three-Layer Loop Detection (`shadow.py`, `taskv3/loop.py`):**
  - `_PerceptionLedger` (SHA-256 of canonical perception text: nudge at `6`, terminate at `15`; anti-oscillation `revisit_memory`).
  - Action-loop counter (`ACTION_LOOP_NUDGE_AFTER=3`, `ACTION_LOOP_TERMINATE_AFTER=8`, cleared only by real progress/downloads/probe changes — **not** mere URL flicker).
  - Page-state stall detector comparing `page_fingerprint` (`PAGE_STATE_STALL_NUDGE_AFTER=8`, terminate at `12`) and shadow fail-fast (`no_progress=3`, `action_repetition=3`).

---

## 7. Workflow Engine, Debugging & Security Safeguards

### 7.1 Workflow Blocks & Adaptive Script Caching (`skyvern/forge/sdk/workflow/`, `script_service.py`)
- Defines **37 `BlockType`s** (`TASK`, `TaskV2`, `FOR_LOOP`, `WHILE_LOOP`, `CONDITIONAL`, `VALIDATION`, `EXTRACTION`, `CODE`, `TEXT_PROMPT`, `LOGIN`, `HUMAN_INTERACTION`, `WAIT`, etc.) executed via Kahn-validated DAG edges (`next_block_label`, `ConditionalBlock`, `finally_block_label`).
- `run_with="code"` + `code_version=2` (`is_adaptive_caching`) compiles `@skyvern.cached` Playwright scripts per block; on runtime failure, `_execute_block_via_agent_if_allowed` runs the AI agent for just that block and logs a `fallback_episode` so `ScriptReviewer` patches the broken selector/block offline.

### 7.2 Debugging & Observability (`artifact/manager.py`, `schemas/action_log.py`, `routes/streaming/`)
- `StepArchiveAccumulator` captures `SCREENSHOT_LLM`, `SCREENSHOT_ACTION`, `SCREENSHOT_FINAL`, raw/trimmed DOM trees, CSS/frame maps, console logs, and structured schema-v1 `ActionLogEvent` records — scrubbing secrets synchronously before persistence.
- `CDPFramePublisher` + 3 decoupled WebSockets (`/stream/...`, `cdp_input.py`, `messages.py`) stream `Page.startScreencast` JPEG frames and allow live interactive takeover (`mark_user_control`).

### 7.3 Security, Secret Masking & Prompt Injection (`context_manager.py`, `secret_redaction.py`, `prompting.py`)
- **Zero-Exposure Secret Placeholders:** Credentials map into `placeholder_<4char>_<field>`; canary substitution diffs (`register_secret_derived_output`) detect Jinja-transformed leaks; raw secrets inject only at the browser typing layer while setting `-webkit-text-security: disc !important` (`SECRET_VISUAL_MASK_SCRIPT`) before action screenshots.
- **Scrubbing:** `secret_redaction.py` strips raw, URL/base64/hex/HTML-encoded secrets and CDP credentials (`cdp_credentials.py:redact_cdp_url`) from artifacts, exceptions, and HAR files.
- **Prompt Injection Defense:** All DOM/text/URL strings pass through Jinja's `| untrusted` filter (NFKC normalization + code-fence/sentinel escaping) inside `BEGIN_UNTRUSTED_WEB_PAGE_DATA ... END_UNTRUSTED_WEB_PAGE_DATA` boundaries.
- **Strict OTP & HITL:** `otp_service.py` treats LLMs only as locators while extracting OTP codes verbatim (`_verbatim_otp_value`); `HumanInteractionBlock` pauses runs safely for user review.

---

## 8. Local Execution & Ollama Findings (`config.py`, `env.ollama.example`, `llm/config_registry.py`)

- **Local Mode (`ENV="local"`):** Runs without Docker, Postgres, Redis, or Temporal using `aiosqlite`, `LocalStorage`, in-memory caches, and `Skyvern.local()`.
- **Ollama Reality:** Configured via `ENABLE_OLLAMA=true`, `OLLAMA_MODEL`, and `OLLAMA_SERVER_URL=http://localhost:11434` (`ollama/{model}` through LiteLLM, omitting `max_tokens`/`max_completion_tokens`). Importantly, **`OLLAMA_SUPPORTS_VISION` defaults to `false`** (`env.ollama.example`, `config.py`): Skyvern intentionally assumes small local Ollama models are text/DOM-first unless a vision-capable model is explicitly enabled.
- **Multi-Tier Model Offloading:** Uses `SECONDARY_LLM_KEY` (and specialized `EXTRACTION_LLM_KEY`, `CHECK_USER_GOAL_LLM_NAME`) to handle lightweight single-click, select, parse, and completion-check tasks separately from heavy planning models — a pattern directly adaptable to VEX's strict `6.4 GB` unified memory budget (sequential single-resident scheduling rather than concurrent multi-model hosting).
