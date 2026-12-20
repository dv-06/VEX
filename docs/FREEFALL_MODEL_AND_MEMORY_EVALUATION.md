# Local model and memory evaluation

**Recommendation for M4 / 16 GB.** Start with the installed qwen3-vl:2b-instruct at 2,048 context, a single serialized inference slot and short structured responses. Give it candidate labels before pixels. Treat every proposed action as untrusted. No additional weights were downloaded. The host sustained the following standalone probe. Minimum practical system RAM, long-context stability and simultaneous desktop headroom remain unmeasured.

## Measurements on 19 December 2026

The default Ollama endpoint was initially unavailable. A temporary home, loopback port, cloud disabled, one loaded model and one parallel request isolated Ollama 0.40.21. Existing GGUF metadata reports qwen3vl, 1.7B, Q4_K_M and CLIP. The model layer is 1,108,016,576 B and projector 822,540,352 B. Their sum is neither the working set nor a safe admission test.

Three sequential /api/generate calls, temperature zero, 32-token ceiling, 30 s keep-alive. Timings below are server-reported milliseconds, one observation each. Load is included in total. Decode excludes image processing and prompt evaluation.

|Input|Expected and observed|Total|Load|Decode|
|---|---|---:|---:|---:|
|JSON ref for Save among e1 Cancel and e2 Save|e2, valid JSON|2,199.9|2,034.2|103.2|
|224×224 uniform red PNG, one-word color|red|3,878.6|1.3|14.9|
|Repeat first request|e2, valid JSON|121.7|0.4|95.9|

After each request /api/ps returned size and size_vram both 1,918,631,934 bytes. Do not sum these overlapping numbers on unified memory. The timed command reported 2,693,316,608 B maximum RSS, wall 7.50 s, user 0.50 s, system 0.65 s. This is a process statistic, not an aggregate peak. An empty generation request with keep_alive zero left zero models after one second and the temporary service was stopped. [Ollama API documentation queried through Context7](https://github.com/ollama/ollama/blob/main/docs/api.md).

Two identical easy outputs do not establish tool-call reliability. There were no actual tools, distractors, full screenshots, long conversations, background Electron windows or stress trials. The first load may benefit from filesystem cache. No Freefall versus VEX inference speed ranking follows.

## Source-level constraints

- VEX app/ai/inference.js:3–7,114–163 defaults to 4,096 context, 768 generated tokens, 12 messages and 16k history characters, with vision checks and timeout. Character truncation cannot guarantee token fit. app/ai/model-lifecycle.js:32,101–108,146–259 switches sequentially, checks residency and shortens five-minute idle time to 45 seconds. A resident-model shortcut precedes preload checks. Avoid evicting unrelated users' models on a shared server.
- app/ai/memory-budget.js:8–12,40–70,264–291,344,384–406 uses Electron plus the larger of process and model estimates, Darwin probes, a 1.2× disk heuristic, 5.5/6.4 GiB and 6.0 recovery. app/ai/coordinator.js:98–108 responds to overrun. In contrast main.js:988–989,1901 and local-vision.js:75–102 can bypass the coordinator through direct Ollama or Studio requests. A sampled estimate can overshoot before cancellation.
- Freefall src/freefall/config.py:53–54, providers/__init__.py:30–31 and providers/openai_compatible.py:15–29,81–98,123–137 support loopback Ollama 11434 and LM Studio 1234 with streamed OpenAI-compatible requests and image data URLs. first_model.py:40,126–127 prefers an installed 4B Qwen3-VL. brain/loop.py:2403–2404 can overlap planning and judgment. No matching Python residency verification or explicit context and eviction policy found. Python plus Swift or Rust, JPEG buffers, audio and optional speech inference require measurement. No evidence proves either full product lighter.

## Admission policy proposed for VEX

Use the user's decimal GB limits conservatively. 5,500,000,000 B warns and 6,400,000,000 B is the ceiling. Existing 6.4 GiB corresponds to about 6.87 billion bytes, roughly 472 MB over the stated ceiling. Enforce the stricter value unless units are clarified.

1. Account for the app process tree, isolated browser, native helpers, speech, OCR, model runtime, images and caches. Count shared allocations once. For discrete Windows GPUs track private committed RAM and dedicated VRAM separately, include both in the combined ceiling, avoid recounting shared GPU pages and require independent headroom on both devices.
2. Use one owner for all inference including legacy vision, speech and embeddings. Deny an unaccounted second model. Serialize swaps, wait for confirmed unload and stop on an unknown owner. Defer optional speech while vision is active. On failed residency checks retain deterministic controls only.
3. Admit only if current unique bytes plus a measured incremental high-water estimate for this context, image and output plus reserve stays below the ceiling. Until profiled, do isolated trials only. On warning cancel prefetch, release old frames and shorten context. At the ceiling block requests, cancel generation, unload owned weights and remeasure before resuming. Polling alone cannot guarantee a hard cap. Use enforceable worker limits where available and refuse unbounded configurations.
4. Start with two downscaled frames, 1,280×720 RGBA each (7,372,800 B together), enforce a separate compressed and transient byte limit, retain only current DOM and a small prior digest. Account for conversion copies, KV cache and large-display spikes. Never persist raw screen buffers by default.

## Candidate decision

|Candidate|Potential use|Evidence and gate|
|---|---|---|
|Installed Qwen3-VL 2B|Occasional crops, disambiguation, short JSON|Only measured candidate. Benchmark small text, mixed DPI and misleading labels before unattended use.|
|Qwen3 0.6B or 1.7B text|Intent routing and short rewrites|Uninstalled candidates. No visual grounding assumed. Switch only if accuracy and latency justify losing vision residency.|
|Qwen3-VL 4B|Possible difficult-image comparison|Freefall preference only. No budget approval from parameter count.|
|Gemma 3 1B text or a compact vision model such as Moondream|Optional comparative trial|Unmeasured. Require license, runtime compatibility, offline and memory checks before adoption.|
|No model|Explicit open, scoped lookup, approved routines, history|Use schema validation, exact target matching, origin checks, arithmetic, selectors, policy, cancellation and outcome comparisons in deterministic code.|

Next measurement should vary 2k/4k context, empty versus full history, crop versus full screen, cold and warm starts and cancellation during preload. Record per-process peaks, system pressure, GPU allocations, first token, end-to-end p50/p95, wrong action and abstention rates. Reject any budget crossing or silent cloud fallback. No minimum-RAM product claim until both operating systems pass.

Candidate catalogs checked for [Qwen3](https://ollama.com/library/qwen3), [Gemma 3](https://ollama.com/library/gemma3) and [Moondream](https://ollama.com/library/moondream). Catalog availability is not a local benchmark.
