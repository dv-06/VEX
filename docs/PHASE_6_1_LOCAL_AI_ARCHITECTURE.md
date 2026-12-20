# Phase 6.1 — VEX Local AI Engine Audit & Architecture

**Project:** VEX (`opensky` repository, branch `vex`)\
**Target Hardware:** Apple M4, 16 GB Unified Memory, 128 GB Internal SSD (macOS `27.2.1`)\
**Bundled Runtime:** Electron `^45.7.0` (bundled Node.js `24.23.0`), CommonJS, Ollama CLI `0.40.21`\
**Status:** Architecture Specification (Phase 6.1) — **Awaiting Review Before Phase 6.2 Implementation**

---

## 1. Existing AI Infrastructure Audit

An end-to-end audit of OpenSky's original AI, speech, IPC, and computer-control integration revealed a compact, security-conscious loopback foundation originally built for single-shot vision-action loops rather than persistent multi-mode desktop AI.

### 1.1 Audited Modules & Observed Behaviour

| Module | Current Responsibility | Verified Constants / APIs / Behaviour |
|---|---|---|
| `app/local-services.js` | Local service endpoints, Ollama tag discovery, model verification, Whisper HTTP STT | Fixed ports on `127.0.0.1` (`studio: 8080`, `whisper: 8178`, `minicpm: 9060`, `ollama: 11434`, overridable via `OPENSKY_*_PORT`). Enforces `redirect: "error"` and `3s` probe timeout via `get()`. `localModel(model)` rejects `*cloud*` tags. `verifyOllama(model)` calls `POST /api/show`, rejects `remote_host` / `remote_model`, and **requires `capabilities.includes("vision")`**. `discover(provider)` calls `GET /api/tags` and returns only `m.name` (stripping model size and metadata). `transcribe()` posts `POST /inference` to Whisper (`30s` timeout) with hallucination filtering and noun hints (`ar`/`hi`/`ja`/`ko`). |
| `app/local-vision.js` | Vision-to-action inference loop (`LocalVision`) | Supports `ollama` (`/api/chat`) and `studio` (`/v1/chat/completions`). Hardcodes `stream: false`, `think: false`, `modelTimeout = 120000`, and `num_predict: point ? 80 : 384` with JSON schema `format`. Runs up to 20 screenshot-action steps (`verifyOllama` → `frame()` → `validate(steps)` → `act()`). Keeps an in-memory `this.history` truncated with `.slice(-8)` (~4 turns). Performs zero `/api/ps` checks, zero `keep_alive` unloads, zero memory checks, and no text-only streaming path. |
| `app/speech.js` | Microphone VAD, PCM16 chunking, early local transcription (`Speech`) | Uses 20 ms PCM16 blocks with `wave()`, `isLoud()`, pause thresholds (`18` default, `13` local), speculative early transcript (`<= 2` attempts, `<= 150` blocks), partial transcription every `15` loud blocks, and hard cap of `1500` blocks (`30s`). |
| `app/minicpm.js` | Local full-duplex speech/caption WebSocket client (`MiniCPM`) | Connects to `ws://127.0.0.1:9060/backend` (`llama.cpp-omni`), `90s` load timeout, `1 MB` max payload, `followRedirects: false`. Explicitly treats replies as captions and forbids interpreting generated text as desktop actions. |
| `app/conversation.js` | Pre-action conversational routing | `conversation(text, history, preferences)` routes only explicit English follow-up regexes lacking `visual` or `action` keywords into a text-only response path. |
| `app/providers.js` | Provider registry, defaults, API key storage (`safeStorage`) | Sets `defaults.ollama = "qwen3-vl:2b-instruct"`. `saveConfig` validates local Ollama selection using `localModel()`. Supports encrypted key storage via Electron `safeStorage` (`readKey`), though VEX requires local-first zero-cloud operation. |
| `app/commands.js` | Zero-AI deterministic desktop shortcuts & app launches | Maps common macOS aliases (`Safari`, `Finder`, `System Settings`, `Chrome`, keyboard chords) locally without invoking any LLM. |
| `app/preload.js` & `app/main.js` | ContextBridge (`window.sky`) & IPC orchestration | `preload.js` strictly enforces `on`, `send`, and `invoke` channel allowlists. `main.js` connects `Guard`, `Numbers`, `LocalCommands`, `connect()`, `act()`, `execute()`, `watchEscape()`, `stop()`, and VEX Stage-3 IPC handlers (`settings`, `save`, `localModels`, `localSetup`, `checkWhisper`, `voice`, `command`, `memoryMetrics`, `storageInfo`, `capturePreview`). |

### 1.2 Baseline Test & Runtime Verification

- **Existing AI & Speech Unit Tests:**\
  `node --test test/ollama.test.js test/local-services.test.js test/local-vision.test.js test/local.test.js test/conversation.test.js test/early-transcription.test.js`\
  **Result:** `59` tests run, `59` passed, `0` failed (`149.5 ms`). All tests use mocked network/timer doubles.
- **Bundled SQLite Capability:**\
  Probed inside Electron `45.7.0` (`process.versions.node === "24.23.0"`): built-in `require("node:sqlite")` is available with zero external npm dependencies and exports `DatabaseSync`, `StatementSync`, `Session`, `constants`, and `backup`.
- **Host Ollama State During Audit:**\
  Ollama CLI `0.40.21` is installed at `/opt/homebrew/bin/ollama` and supports `ollama ps`, `/api/tags`, `/api/show`, `/api/ps`, and `keep_alive`. At audit time, `127.0.0.1:11434` is stopped, `~/.ollama` does not exist, and no local models are downloaded yet (`localModels("ollama")` safely returns `"Start Ollama to list installed models."`).
- **macOS Memory Telemetry Tools Verified on Apple M4 (`16 GB`):**\
  - `hw.memsize`: `17,179,869,184` bytes (`16 GiB`), `vm.pagesize`: `16,384` bytes.\
  - Electron `app.getAppMetrics()` returns per-process `memory.workingSetSize` and `memory.peakWorkingSetSize` (current Electron multi-process `workingSetSize` sum observed at `~782–845 MB`, which **over-counts shared framework memory**).\
  - `/usr/bin/footprint -p <pid>` reports non-overlapping per-process `phys_footprint`.\
  - `memory_pressure -Q` (`System-wide memory free percentage: 68%` at baseline) and `vm_stat` report global Apple Silicon memory pressure and page activity.

---

## 2. Current Functionality vs. Missing Functionality

| Capability Domain | Implemented Today (OpenSky Baseline) | Missing / Required for VEX |
|---|---|---|
| **Ollama Detection & Discovery** | `endpoint("ollama")`, loopback `GET /api/tags` returning raw names, `verifyOllama()` inspecting `/api/show`. | Active daemon connection manager (`/api/version` heartbeat, CLI path detection, graceful offline recovery), rich model catalog (`size`, `parameter_size`, `quantization_level`, `capabilities`, `family`), external SSD (`OLLAMA_MODELS`) status reporting. |
| **Chat & Multi-Mode Inference** | Vision-only Computer Mode loop (`LocalVision`) with `stream: false`; narrow regex follow-ups in `conversation.js`. | Unified streaming text/chat inference (`stream: true` NDJSON), text-only models for Home/Study/Developer modes (relaxing mandatory `"vision"` requirement outside Computer Mode), AbortController cancellation, per-request queuing. |
| **Model Lifecycle Control** | None. Models remain cached in Ollama memory until Ollama's default 5-minute timeout expires. | Strict single-model residency: query `/api/ps`, unload any active model (`keep_alive: 0`) before loading another, track explicit states (`unloaded`, `loading`, `ready`, `inferring`, `unloading`, `error`), idle timeout unload, and app-quit cleanup. |
| **Memory Budget Governance** | Settings screen displays UI meters backed by summed Electron `app.getAppMetrics()` `workingSetSize` only (`~0.8 GB`). | Combined VEX + Ollama process + `/api/ps` model residency tracking without double-counting shared unified memory, `memory_pressure` / `vm_stat` pressure integration, automated `5.5 GB` warning trigger, and hard `6.4 GB` inference gate + emergency unload. |
| **Persistence & Memory** | Ephemeral `this.history` truncated to last 8 items in `LocalVision`; JSON config file only. | Local SQLite database (`node:sqlite`) for `conversations`, `messages`, `tasks`, `task_steps`, `settings`, and user-controlled `memory_entries` with credential/OTP/banking exclusion rules. |
| **Speech & Voice** | Whisper HTTP `30s` chunk transcription + VAD (`Speech`) + MiniCPM live caption socket (`MiniCPM`). | Coordination between active STT model (`whisper` / `minicpm`) and active Ollama LLM under the shared `6.4 GB` memory budget so Whisper/MiniCPM + an LLM never breach memory simultaneously. |
| **Computer Mode Safety** | `Guard`, `Numbers`, `LocalCommands`, `review.js` approval card, `watchEscape()` Esc stop, Pause/Stop. | Must remain 100% intact and cleanly decoupled from general chat inference so Computer Mode continues to operate deterministically and safely. |

---

## 3. Proposed Module Architecture

VEX will introduce a focused set of CommonJS main-process AI modules under `app/ai/`, orchestrated by a single `AICoordinator` behind the existing `app/preload.js` contextBridge boundary. **No Electron replacement, no Vite/React runtime, and no cloud APIs are introduced.**

### 3.1 Proposed File Layout (Phase 6.2+)

- `app/ai/coordinator.js` — Single entry point wired into `app/main.js`; arbitrates between Home/Study/Developer chat, Computer Mode (`LocalVision`), Voice/Speech (`Speech`/`MiniCPM`), and the SQLite store.
- `app/ai/ollama-client.js` — **Ollama Connection Manager**: loopback `127.0.0.1` HTTP client, health/version checks, `/api/tags` metadata enrichment, `/api/show` capability inspection, streaming NDJSON `/api/chat` parser, and `OLLAMA_MODELS` inspection.
- `app/ai/model-lifecycle.js` — **Model Lifecycle Manager**: single-active-model state machine, `/api/ps` verification, sequential unload-before-load (`keep_alive: 0`), idle-timer auto-unload, and mutual-exclusion queue.
- `app/ai/memory-budget.js` — **Memory Budget Manager**: combines Electron footprint, Ollama process metrics, `/api/ps` residency, and `memory_pressure -Q` / `vm_stat` into conservative anti-double-counting estimates enforcing `5.5 GB` warning and `6.4 GB` hard limits.
- `app/ai/inference.js` — **Inference Manager**: single-flight queue, `AbortController` cancellation, bounded timeouts, structured streaming deltas to `workspace.js` / `bar.js`, and capability routing (requiring `vision` only for visual Computer Mode steps).
- `app/ai/store.js` — **Persistent Data Store**: `node:sqlite` (`DatabaseSync`) schema migrations, WAL mode, parameterized queries, explicit memory controls, and sensitive-pattern filter.

### 3.2 System Architecture Diagram

```mermaid
flowchart LR
    subgraph Renderer["Renderer Windows (Sandbox Enabled)"]
        WS["workspace.html + workspace.js (Home / Computer / Study / Developer / Settings)"]
        BAR["bar.html + bar.js (Quick Bar)"]
    end

    PRE["app/preload.js (window.sky allowlisted IPC)"]

    subgraph Main["Electron Main Process (CommonJS)"]
        IPC["app/main.js IPC Router"]
        COORD["app/ai/coordinator.js (AICoordinator)"]
        MEM["app/ai/memory-budget.js (Memory Budget Manager)"]
        LIFE["app/ai/model-lifecycle.js (Model Lifecycle Manager)"]
        OLL["app/ai/ollama-client.js (Ollama Connection Manager)"]
        INF["app/ai/inference.js (Inference Manager)"]
        SQL["app/ai/store.js (node:sqlite DatabaseSync)"]
        VIS["app/local-vision.js + app/controls/* (Computer Mode & Guard)"]
        VOX["app/speech.js + app/minicpm.js (Whisper / MiniCPM)"]
    end

    subgraph LocalHost["Localhost & macOS Kernel (Offline)"]
        OLLD["Ollama Daemon 127.0.0.1:11434 + OLLAMA_MODELS (Internal / External SSD)"]
        WHISP["Whisper Server 127.0.0.1:8178"]
        MACMEM["macOS Telemetry: footprint / vm_stat / memory_pressure"]
        DBFILE["Local SQLite File (userData/vex.db)"]
    end

    WS <--> PRE
    BAR <--> PRE
    PRE <--> IPC
    IPC <--> COORD
    IPC <--> VIS
    COORD --> INF
    COORD --> SQL
    INF --> LIFE
    INF --> OLL
    LIFE --> OLL
    LIFE --> MEM
    VIS --> LIFE
    VOX --> MEM
    MEM --> MACMEM
    MEM --> OLL
    OLL <--> OLLD
    VOX <--> WHISP
    SQL <--> DBFILE
```

---

## 4. Model Lifecycle Architecture

Only **one active Ollama model** may reside in unified memory at any time. Switching between Home/Study/Developer chat and Computer Mode vision models—or choosing a new default in Settings—must explicitly drain active inference, unload the resident model, check the memory budget, and only then warm or run the target model.

### 4.1 Model Lifecycle Flowchart

```mermaid
flowchart TD
    REQ["New Inference or Model Switch Request"] --> CHECK_OLL["Check Ollama Connection Manager (/api/version)"]
    CHECK_OLL -->|"Offline / Unreachable"| ERR_OFF["Return Offline Error + Keep Local UI Usable"]
    CHECK_OLL -->|"Online"| LOCK["Acquire Single-Flight Queue Lock"]

    LOCK -->|"Queue Busy (Overlap Blocked)"| QUEUE_OR_REJ["Reject Concurrent Run or Wait Until Aborted"]
    LOCK -->|"Lock Acquired"| CHECK_MEM["Evaluate Memory Budget Manager"]

    CHECK_MEM -->|"Estimated >= 6.4 GB or Critical System Pressure"| BLOCK_MEM["Block Inference + Trigger Emergency Unload (keep_alive: 0)"]
    CHECK_MEM -->|"5.5 GB <= Estimated < 6.4 GB"| WARN_MEM["Emit 5.5 GB Warning + Allow Only If Target Fits Safely"]
    CHECK_MEM -->|"< 5.5 GB (Healthy)"| INSPECT_PS["Query Ollama GET /api/ps"]

    WARN_MEM --> INSPECT_PS
    INSPECT_PS -->|"Different Model Resident in /api/ps"| UNLOAD_PREV["Unload Previous Model (POST /api/chat keep_alive: 0) + Poll /api/ps"]
    UNLOAD_PREV -->|"Unload Failed / Timed Out"| FAIL_UNLOAD["Abort Load + Surface Memory Risk Error"]
    UNLOAD_PREV -->|"Confirmed Unloaded"| PRECHECK_FIT

    INSPECT_PS -->|"No Model Resident"| PRECHECK_FIT["Compare Model Size Estimate Against Remaining Headroom to 6.4 GB"]
    INSPECT_PS -->|"Same Model Already Resident"| STATE_INF

    PRECHECK_FIT -->|"Exceeds 6.4 GB Projected Budget"| REJECT_FIT["Reject Load (Recommend Smaller Quantisation / Model)"]
    PRECHECK_FIT -->|"Fits Budget"| STATE_LOAD["State = loading -> Execute Streaming /api/chat"]

    STATE_LOAD -->|"Load Error / OOM"| CLEAN_ERR["State = error -> Force keep_alive: 0 Cleanup + Release Lock"]
    STATE_LOAD -->|"First Token / Ready"| STATE_INF["State = inferring -> Stream Chunks to UI"]

    STATE_INF -->|"Cancel (AbortController / Esc / Stop)"| CANCEL["Abort HTTP Stream + Release Lock"]
    STATE_INF -->|"Timeout (120s)"| CLEAN_ERR
    STATE_INF -->|"Completed"| STATE_READY["State = ready -> Start Idle Unload Timer"]

    STATE_READY -->|"Idle Timer Expires / App Quit / Mode Unload"| UNLOAD_IDLE["POST /api/chat keep_alive: 0 -> State = unloaded"]
```

### 4.2 Lifecycle Rules

1. **Single-Flight Mutual Exclusion:** Only one inference job runs at a time across Home, Study, Developer, Quick Bar, and Computer Mode. Calling `execute()` or `chat()` while another run is active must either abort the previous stream cleanly (on explicit user cancel/replace) or reject overlapping work cleanly.
2. **Explicit Unload Sequence:** Ollama does not guarantee immediate unload unless requested via `keep_alive: 0` on `/api/chat` (or `/api/generate`). `ModelLifecycleManager` follows every `keep_alive: 0` request with a short poll of `GET /api/ps` (up to `3s`) before loading another model.
3. **Mode Transition Policy:** On switching from a large text/code model to a vision model (e.g., `qwen3-vl:2b-instruct` for Computer Mode), `ModelLifecycleManager` proactively unloads the text model first, freeing unified memory immediately.
4. **Application Shutdown Hook:** Electron `before-quit` issues a bounded (`<= 1.5s`) `keep_alive: 0` unload for any resident model reported by `/api/ps` so VEX never leaves orphaned gigabytes allocated inside Ollama after exit.

---

## 5. Memory Monitoring & Enforcement Strategy

### 5.1 Budget Thresholds

| Threshold | Budget Zone | Required System & UI Behaviour |
|---|---|---|
| `< 5.5 GB` | **Nominal** | Normal operation; show conservative combined usage badge and breakdown (VEX + Ollama + System Pressure). |
| `5.5 GB – 6.39 GB` | **Warning (`>= 5.5 GB`)** | Emit IPC `memory-warning` event; pause speculative preloads (e.g., disable model warm-up on mode switch); shorten idle unload timer (e.g., `30s`); warn user if selected model is close to ceiling. |
| `>= 6.4 GB` | **Hard Limit (`6.4 GB`)** | **Block all new inference requests immediately**; abort non-critical generation; issue `keep_alive: 0` unload to Ollama; display actionable recovery prompt ("Hard 6.4 GB memory budget reached — model unloaded. Close unused tabs or select a smaller model."). |

### 5.2 Unified Memory Accounting on Apple M4 (Anti-Double-Counting)

Apple Silicon shares `16 GB` physical DRAM across CPU, GPU (Metal), and Chromium/Electron processes. Naive summation introduces severe distortion:

1. **Why Electron `workingSetSize` Alone Is Wrong:**\
   During probing of VEX (`Electron 45.7.0`, 6 processes), summing `app.getAppMetrics()[i].memory.workingSetSize` yielded `~782–845 MB`. `workingSetSize` includes shared dynamic libraries and mapped Chromium pages present in multiple child processes, inflating VEX's true incremental footprint, and ignores Ollama completely.
2. **Why Adding Ollama Process RSS + `/api/ps` Model `size` Double-Counts:**\
   Ollama spawns `ollama serve` and a `llama-server` / runner subprocess whose resident/unified GPU allocations overlap the `size` and `size_vram` reported by `GET /api/ps`. Simply summing `ollamaProcessMemory + psModelSize` counts the loaded weights twice.

#### Measurement Breakdown to Track Independently

`MemoryBudgetManager` tracks and exposes five separate telemetry fields—never conflating estimated values with exact hardware counters:

1. **VEX Electron Footprint (`vexBytes`, `vexSource`):**\
   - *Preferred (sampled conservatively every `5s` or pre-inference, never tight-looped):* `/usr/bin/footprint -p <pids>` parsed for non-overlapping `phys_footprint` across VEX's main + renderer + helper PIDs.\
   - *Fallback (if `/usr/bin/footprint` times out or lacks permissions):* Use `app.getAppMetrics()` (`workingSetSize`) explicitly marked as `method: "working_set_upper_bound"`.
2. **Ollama Process Footprint (`ollamaProcessBytes`):**\
   - Discover local `ollama` (`ollama serve` + runner children) PIDs via `pgrep -x ollama` (and child PIDs) and sample `phys_footprint` (or `ps -o rss=` fallback marked as upper bound).
3. **Ollama Model Residency (`modelResidencyBytes`, `modelVramBytes`):**\
   - Parsed directly from `GET http://127.0.0.1:11434/api/ps` (`models[0].size`, `models[0].size_vram`, `models[0].name`).
4. **System Memory Pressure (`systemFreePct`, `pressureLevel`, `swapinsDelta`):**\
   - Parsed from `memory_pressure -Q` (`System-wide memory free percentage`) and `vm_stat` (`Pages free`, `Pages speculative`, `Swapins`).
5. **Conservative Combined VEX + AI Estimate (`combinedEstimatedBytes`):**\
   - **Formula (prevents double-counting model weights):**
     $$\text{ollamaCombinedBytes} = \max(\text{ollamaProcessBytes},\ \text{modelResidencyBytes})$$
     $$\text{combinedEstimatedBytes} = \text{vexBytes} + \text{ollamaCombinedBytes} + \text{whisperOrMiniCpmBytes}$$
   - When `systemFreePct` drops below `15%` (`memory_pressure` warn/critical), the budget manager escalates to **Warning** (`>= 5.5 GB` policy) or **Hard Limit** (`>= 6.4 GB` policy) even if `combinedEstimatedBytes` has not crossed `6.4 GB`, protecting macOS stability on a `16 GB` machine.

### 5.3 Pre-Load Fit Gate & Honest Telemetry UI

- **Pre-Load Check:** Before loading an unloaded model of tag size $M_{\text{disk}}$ (from `/api/tags` `size`, plus a conservative `1.20x` KV-cache / context overhead multiplier for small context windows), check:
  $$\text{vexBytes} + (M_{\text{disk}} \times 1.20) + \text{activeAudioServerBytes} < 6.4\ \text{GB}$$
  If projected residency exceeds `6.4 GB`, refuse to start the load and explain the projected requirement instead of triggering macOS swap thrashing.
- **UI Presentation Requirement:** All UI readouts in Settings ("Memory & Performance") must label `combinedEstimatedBytes` as **"Estimated Combined Footprint"** alongside raw separate values for VEX Electron, Ollama Resident Model, and macOS Free Memory %, and show `"measurementMode": "conservative_estimate"` when fallback metrics (`workingSetSize` / `rss`) are used.

### 5.4 Known Telemetry Limitations (Documented for Phase 6.2)

- Sub-second transient allocation spikes inside Metal during prompt evaluation cannot be caught synchronously between `5s` polling intervals; therefore, VEX enforces a `1.20x` pre-load headroom factor below `6.4 GB` plus OS `memory_pressure -Q` escalation.
- If Ollama runs externally via a LaunchAgent or Homebrew service owned by the same user, `footprint` works; if ownership differs or `footprint` is unavailable, fallback to `ps -o rss=` overestimates rather than underestimates (safe conservative bias).

---

## 6. SQLite Database Schema Proposal

### 6.1 Engine Choice & Storage Location

- **Engine:** Electron's built-in `node:sqlite` (`DatabaseSync`) available in Node `24.23.0` — zero native C++ rebuilds (`node-gyp` eliminated), zero new npm dependencies, zero bundled SQLite size bloat.
- **Path:** `<app.getPath("userData")>/vex.db` (outside the Git repository and `app.asar`). Enables `PRAGMA journal_mode = WAL;`, `PRAGMA foreign_keys = ON;`, and `PRAGMA synchronous = NORMAL;`.
- **Migrations:** Managed via `PRAGMA user_version` with deterministic additive SQL steps.

### 6.2 Proposed Relational Schema

```sql
CREATE TABLE IF NOT EXISTS conversations (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('home', 'computer', 'study', 'developer')),
  model_name      TEXT,
  workspace_path  TEXT,
  archived        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content         TEXT NOT NULL,
  model_name      TEXT,
  status          TEXT NOT NULL DEFAULT 'complete' CHECK (status IN ('streaming', 'complete', 'cancelled', 'error')),
  token_count     INTEGER,
  latency_ms      INTEGER,
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('computer', 'study', 'developer')),
  goal            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'awaiting_approval', 'completed', 'stopped', 'failed')),
  created_at      INTEGER NOT NULL,
  completed_at    INTEGER
);

CREATE TABLE IF NOT EXISTS task_steps (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_index      INTEGER NOT NULL,
  action_summary  TEXT NOT NULL,
  approval_state  TEXT NOT NULL CHECK (approval_state IN ('auto', 'approved', 'denied', 'not_required')),
  outcome         TEXT NOT NULL CHECK (outcome IN ('ok', 'blocked', 'error')),
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key             TEXT PRIMARY KEY,
  value_json      TEXT NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_entries (
  id              TEXT PRIMARY KEY,
  scope           TEXT NOT NULL CHECK (scope IN ('global', 'study', 'developer')),
  content         TEXT NOT NULL,
  source_conv_id  TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  user_approved   INTEGER NOT NULL DEFAULT 1 CHECK (user_approved = 1),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_scope ON memory_entries(scope, updated_at);
```

### 6.3 Privacy & Sensitive-Data Exclusion Policy

1. **Explicit User Control Over Long-Term Memory:** `memory_entries` (`user_approved = 1`) is **never populated silently** in the background. Entries are saved only via explicit user action ("Save to memory") or confirmed prompt suggestion, and users can inspect or delete any record in Settings -> Privacy / Storage.
2. **Sensitive Data Filter (Hard Exclusion Before Persistence):** Before persisting prompts/memories—and always when Computer Mode handles password/OTP/banking UI contexts—apply a deterministic pre-persistence redaction/block filter:
   - Never persist `memory_entries` containing common secret markers (`password`, `passcode`, `OTP`, `2FA`, `one-time`, `CVV`, `PIN`, `API key`, `Bearer `, private key blocks `-----BEGIN`, banking/card digit sequences, or `macOS Secure Input` contexts flagged by `app/controls/input-guard.js`).
   - Do not persist raw desktop screenshots (`base64` / PNG buffers) inside SQLite `messages` or `task_steps` (prevents both credential leakage and `128 GB` SSD bloat).
   - Provide an **Ephemeral / Incognito Chat** toggle in the composer that skips SQLite `messages` writes entirely.

---

## 7. IPC & Security Boundaries

### 7.1 Preload Channel Surface (`app/preload.js`)

Renderer windows remain strictly isolated (`contextIsolation: true`, `nodeIntegration: false`, no direct `fs`/`child_process`/`sqlite` access). Existing allowlisted `sky.invoke` / `sky.send` / `sky.on` contracts remain intact, extended in Phase 6.2 only with validated AI/conversation/memory channels:

- **`invoke` additions:** `ai:status`, `ai:models:list` (rich metadata), `ai:models:select`, `ai:models:unload`, `ai:chat:send`, `ai:chat:cancel`, `ai:memory:status`, `db:conversations:list`, `db:conversations:create`, `db:conversations:get`, `db:conversations:delete`, `db:memory:list`, `db:memory:save`, `db:memory:delete`.
- **`on` event streams:** `ai:chat:delta`, `ai:chat:done`, `ai:model:state`, `ai:memory:alert` (sent only to authorized VEX windows).

### 7.2 Network & Local Model Verification Boundaries

1. **Zero Cloud Fallback:** No external HTTPS endpoint is ever queried automatically if Ollama fails. All AI endpoints remain pinned to `127.0.0.1` with `redirect: "error"` (preserving `app/local-services.js`).
2. **Preserve Remote-Tag & Remote-Host Rejection:** Keep `localModel()` (`*cloud*` rejection) and `verifyOllama()` (`remote_host` / `remote_model` rejection) so Ollama cloud-proxied models cannot silently route data off-device.
3. **External SSD Storage (`OLLAMA_MODELS`) Compatibility:**\
   On a `128 GB` internal SSD, users frequently move Ollama blobs to an external SSD via `OLLAMA_MODELS=/Volumes/<Drive>/ollama`. VEX must:
   - Detect `process.env.OLLAMA_MODELS` (or inspect `ollama` daemon storage path info safely without mutating user configs) and display internal vs. external volume free space cleanly in Settings -> Storage.
   - Surface a clear error if an external SSD is unmounted (causing `/api/tags` to drop models or load failures) without wiping user preferences or SQLite history.
4. **Computer Mode Isolation:** Chat streaming payloads (`AICoordinator`) never gain direct mouse/keyboard privileges. Desktop actuation remains strictly inside `LocalVision` + `Guard` + `review.js` + `Escape` emergency stop.

---

## 8. Failure Handling & Recovery Matrix

| Failure Condition | Detection Signal | Required Recovery Behaviour |
|---|---|---|
| **Ollama Daemon Not Running** | `ECONNREFUSED` / `3s` timeout on `127.0.0.1:11434` | Keep Home, Study, Developer history, Settings, and deterministic `LocalCommands` usable; show non-blocking "Ollama Offline" badge with "Retry Connection" and setup instructions (`ollama serve`). |
| **Zero Models Installed** | `GET /api/tags` returns `{ models: [] }` | Display "No local models installed" guidance without auto-downloading anything in background; preserve existing SQLite history browsing. |
| **Model Load Failure / OOM** | Ollama returns `500` / runner crash / stream reset | Transition lifecycle to `error`, issue best-effort `keep_alive: 0`, free queue lock, clear partially streamed placeholder message, surface raw Ollama error summary + smaller model hint. |
| **Memory Exceeds `5.5 GB` / `6.4 GB`** | `MemoryBudgetManager` poll or pre-load check | At `5.5 GB`: warn UI and cancel idle warmups. At `6.4 GB` (or critical OS `memory_pressure`): refuse new inference, abort active non-critical stream, and execute `keep_alive: 0` unload. |
| **Inference Timeout (`120s`) / Hang** | No response chunks or total deadline exceeded | Trigger `AbortController.abort()`, release single-flight lock, mark partial assistant message `status = 'error'`, leave UI responsive for retry. |
| **User Cancellation (`Stop` / `Esc`)** | UI Cancel button, Quick Bar cancel, or global `Escape` | Abort active fetch stream immediately; in Computer Mode, preserve immediate `watchEscape()` hardware stop and clear armed execution state; save any partial message with `status = 'cancelled'`. |
| **External SSD Disconnected** | Selected model disappears from `/api/tags` or `ENODEV`/`ENOENT` | Inform user that configured model/external storage is unavailable without deleting saved settings or history. |
| **SQLite Write Failure / Disk Full** | `node:sqlite` throws `SQLITE_FULL` / `IOERR` | Fall back gracefully to in-memory session operation, surface non-fatal storage warning, and block new writes rather than crashing Electron main process. |

---

## 9. Testing Strategy

1. **Automated Unit Tests (`node --test` via `npm run check`):**
   - Preserve all existing tests (`59` passing AI/speech tests plus full suite).
   - Add deterministic mocked unit suites in `test/`:
     - `ollama-client.test.js`: `/api/version`, `/api/tags` metadata parsing, `/api/show` text vs. vision capability routing, NDJSON stream parsing, `127.0.0.1` + `redirect: "error"` enforcement, `OLLAMA_MODELS` reporting.
     - `model-lifecycle.test.js`: single-active-model enforcement, `keep_alive: 0` unload before switching models, `/api/ps` confirmation loop, rejection of overlapping inference, abort cleanup.
     - `memory-budget.test.js`: anti-double-counting formula `max(ollamaProcessBytes, modelResidencyBytes)`, `5.5 GB` warning trigger, `6.4 GB` hard block + auto-unload, `memory_pressure -Q` escalation, fallback labelling when `footprint` is mocked unavailable.
     - `sqlite-store.test.js`: `node:sqlite` schema creation in `:memory:` or temp dir, CRUD for conversations/messages/tasks, sensitive-pattern exclusion (`password`, `OTP`, `CVV`, `Bearer`, keys), graceful error handling.
2. **Application Packaging & Smoke Gate (`npm run smoke` + `npm run pack`):**
   - Verify `scripts/verify-package.js` keeps `app.asar` strict (`node:sqlite` requires zero unpack rules) and `docs/` remains excluded from the distributable binary.
3. **Optional Live Ollama Hardware Integration Verification (User-Opt-In Only):**
   - Executed only after the user installs/chooses local models (never auto-downloaded by VEX tests): load model A → verify `ollama ps` residency + memory meter reading → switch to model B → confirm model A disappears from `ollama ps` before model B loads → simulate `Escape` / cancel mid-stream → verify SQLite persistence across app restart.

---

## 10. Recommended Implementation Sequence (Phase 6.2 Onwards)

Implement strictly incrementally, verifying tests and visual behaviour after each sub-phase:

- **Phase 6.2 — Ollama Connection Manager & Rich Discovery (`app/ai/ollama-client.js`):**\
  Implement connection heartbeat, `/api/tags` size/quant metadata, text-capable model inspection (separating chat vs. Computer Mode `vision` checks), and wire real model list + offline status into Settings -> AI Models.
- **Phase 6.3 — Memory Budget Manager (`app/ai/memory-budget.js`):**\
  Implement `/usr/bin/footprint` + `memory_pressure -Q` + `vm_stat` + `/api/ps` unified memory telemetry, replace the Settings Electron-only sum with honest estimated breakdowns, and enforce `5.5 GB` warning and `6.4 GB` hard limits.
- **Phase 6.4 — Model Lifecycle & Streaming Inference (`app/ai/model-lifecycle.js`, `app/ai/inference.js`, `app/ai/coordinator.js`):**\
  Implement one-model-at-a-time unload-before-load, NDJSON streaming chat, cancellation, timeouts, and wire live local AI conversations into **Home**, **Quick Bar (`bar.js`)**, and **Computer Mode** coordination.
- **Phase 6.5 — Persistent SQLite Store & Privacy Controls (`app/ai/store.js`):**\
  Implement `node:sqlite` (`vex.db`), restore persistent conversation lists/history across app launches, expose Privacy/Storage deletion controls and ephemeral chat mode, and enforce sensitive-data filtering.
- **Phase 6.6 — Study & Developer Mode Local Workflows + Speech Coordination:**\
  Connect local document extraction (PDF/DOCX/PPTX) and workspace code context to `InferenceManager` under the same `6.4 GB` budget, plus mutually aware coordination with local Whisper/MiniCPM voice servers.
