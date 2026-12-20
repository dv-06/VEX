const { EventEmitter } = require("node:events");

const DEFAULT_MAX_HISTORY_MESSAGES = 12;
const DEFAULT_MAX_HISTORY_CHARS = 16000;
const DEFAULT_NUM_CTX = 4096;
const DEFAULT_MAX_TOKENS = 768;
const DEFAULT_TIMEOUT_MS = 120000;

function trimHistory(
  history = [],
  maxMessages = DEFAULT_MAX_HISTORY_MESSAGES,
  maxChars = DEFAULT_MAX_HISTORY_CHARS,
) {
  if (!Array.isArray(history) || !history.length) return [];
  const clean = history
    .filter(
      (m) =>
        m &&
        ["user", "assistant"].includes(m.role) &&
        typeof m.content === "string" &&
        m.content.trim(),
    )
    .map((m) => ({ role: m.role, content: m.content }));

  const sliced = clean.slice(-maxMessages);
  const kept = [];
  let charBudget = maxChars;
  for (let i = sliced.length - 1; i >= 0; i--) {
    const entry = sliced[i];
    if (kept.length > 0 && entry.content.length > charBudget) break;
    kept.unshift(entry);
    charBudget = Math.max(0, charBudget - entry.content.length);
  }
  return kept;
}

class InferenceManager extends EventEmitter {
  constructor({
    ollamaClient,
    lifecycle,
    memoryBudget,
    defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
    defaultNumCtx = DEFAULT_NUM_CTX,
    defaultMaxTokens = DEFAULT_MAX_TOKENS,
    maxHistoryMessages = DEFAULT_MAX_HISTORY_MESSAGES,
    maxHistoryChars = DEFAULT_MAX_HISTORY_CHARS,
  }) {
    super();
    if (!ollamaClient || !lifecycle) {
      throw Error("OllamaClient and ModelLifecycleManager are required.");
    }
    this.ollamaClient = ollamaClient;
    this.lifecycle = lifecycle;
    this.memoryBudget = memoryBudget;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.defaultNumCtx = defaultNumCtx;
    this.defaultMaxTokens = defaultMaxTokens;
    this.maxHistoryMessages = maxHistoryMessages;
    this.maxHistoryChars = maxHistoryChars;

    this.activeRun = null;
  }

  isBusy() {
    return Boolean(this.activeRun);
  }

  cancelActive(reason = "Cancelled by user") {
    if (!this.activeRun) return false;
    this.activeRun.cancelled = true;
    this.activeRun.controller.abort(Error(reason));
    return true;
  }

  async generate(
    {
      model,
      prompt,
      history = [],
      systemPrompt = "",
      images = [],
      requireVision = false,
      contextLength = this.defaultNumCtx,
      maxTokens = this.defaultMaxTokens,
      timeoutMs = this.defaultTimeoutMs,
      think = false,
      temperature,
      format,
      releaseAfter = false,
      signal: callerSignal,
    },
    onChunk,
  ) {
    if (this.activeRun) {
      throw Error(
        "Another local inference request is already running. Cancel or wait for it to finish.",
      );
    }
    if (!model) {
      throw Error("Select a local Ollama model in Settings → AI Models first.");
    }
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw Error("Prompt cannot be empty.");
    }

    callerSignal?.throwIfAborted();
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      ...(callerSignal ? [callerSignal] : []),
      ...(releaseAfter ? [AbortSignal.timeout(timeoutMs)] : []),
    ]);
    const runState = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      model,
      controller,
      cancelled: false,
      startedAt: Date.now(),
    };
    this.activeRun = runState;
    this.emit("start", { id: runState.id, model });

    let loadAttempted = false;
    let residentInferenceBytes;
    let output;
    try {
      if (this.memoryBudget) {
        const check = await this.memoryBudget.canInfer({ forceSample: true });
        if (!check.allowed) {
          const error = Error(check.reason);
          error.code = "MEMORY_BLOCKED";
          throw error;
        }
      }

      signal.throwIfAborted();
      const needsVision = Boolean(
        requireVision || (Array.isArray(images) && images.length > 0),
      );
      const details = await this.ollamaClient.getModelDetails(model, signal);
      if (needsVision && !details.supportsVision) {
        throw Error(
          `Model ${model} does not advertise vision capability. Choose a vision model (e.g. qwen3-vl:2b-instruct) for visual tasks.`,
        );
      }

      loadAttempted = true;
      await this.lifecycle.ensureLoaded(model, {
        contextLength: releaseAfter ? contextLength : undefined,
        signal,
        onProgress: (p) => this.emit("progress", p),
      });

      signal.throwIfAborted();
      if (releaseAfter && this.memoryBudget) {
        const ready = await this.memoryBudget.canInfer({ forceSample: true });
        if (!ready.allowed) {
          const error = Error(ready.reason);
          error.code = "MEMORY_BLOCKED";
          throw error;
        }
        residentInferenceBytes = ready.snapshot?.estimatedCombinedBytes;
      }
      signal.throwIfAborted();

      const messages = [];
      if (systemPrompt && systemPrompt.trim()) {
        messages.push({ role: "system", content: systemPrompt.trim() });
      }
      messages.push(
        ...trimHistory(history, this.maxHistoryMessages, this.maxHistoryChars),
      );

      const userMessage = { role: "user", content: prompt.trim() };
      if (Array.isArray(images) && images.length > 0) {
        userMessage.images = images;
      }
      messages.push(userMessage);

      const result = await this.ollamaClient.chatStream(
        {
          model,
          messages,
          think,
          format,
          requireComplete: releaseAfter,
          keepAlive: this.lifecycle.keepAlive,
          timeoutMs,
          options: {
            ...(Number.isFinite(temperature) ? { temperature } : {}),
            num_ctx: Math.max(512, Number(contextLength) || this.defaultNumCtx),
            num_predict: Math.max(
              32,
              Number(maxTokens) || this.defaultMaxTokens,
            ),
          },
        },
        (evt) => {
          onChunk?.(evt);
          this.emit("chunk", { id: runState.id, model, ...evt });
        },
        signal,
      );

      if (
        releaseAfter &&
        (result.done !== true || result.doneReason !== "stop")
      )
        throw Error("The model did not finish its structured decision.");
      this.lifecycle.touchActivity();
      const latencyMs = Date.now() - runState.startedAt;
      output = {
        ...result,
        model,
        latencyMs,
        cancelled: false,
        ...(releaseAfter ? { residentInferenceBytes } : {}),
      };
      if (!releaseAfter) this.emit("done", { id: runState.id, ...output });
    } catch (error) {
      const cancelled = runState.cancelled || signal.aborted;
      const cleanMessage = cancelled
        ? "Inference cancelled."
        : error?.message === "fetch failed"
          ? "Lost connection to local Ollama server. Verify Ollama is running and retry."
          : error?.message || "Local inference failed.";
      const err = Error(cleanMessage);
      err.cancelled = cancelled;
      err.code =
        signal.reason?.name === "TimeoutError" ? "MODEL_TIMEOUT" : error.code;
      this.emit("runError", {
        id: runState.id,
        model,
        cancelled,
        message: cleanMessage,
      });
      throw err;
    } finally {
      try {
        if (releaseAfter && loadAttempted) {
          const started = performance.now();
          try {
            const state = await this.lifecycle.unload(
              "decision_phase_end",
              AbortSignal.timeout(7000),
            );
            if (state?.state !== "IDLE")
              throw Error("Unload state unavailable");
            if (
              (await this.ollamaClient.listRunning(AbortSignal.timeout(3000)))
                .length
            )
              throw Error("A model is still resident");
            const memory = await this.memoryBudget?.sample({ force: true });
            if (output && memory?.status === "blocked") {
              const error = Error(
                "Blocked: memory remains above the decision budget after release.",
              );
              error.code = "MEMORY_BLOCKED";
              throw error;
            }
            if (output) {
              output.releaseMs = Math.round(performance.now() - started);
              output.postReleaseMemoryBytes = memory?.estimatedCombinedBytes;
            }
          } catch (cause) {
            if (cause.code === "MEMORY_BLOCKED") throw cause;
            const error = Error(
              "Blocked: Ollama model release could not be confirmed.",
            );
            error.code = "MODEL_RELEASE_UNCONFIRMED";
            throw error;
          }
        }
      } finally {
        if (this.activeRun?.id === runState.id) this.activeRun = null;
      }
    }
    signal.throwIfAborted();
    if (releaseAfter) this.emit("done", { id: runState.id, ...output });
    return output;
  }
}

module.exports = {
  InferenceManager,
  trimHistory,
  DEFAULT_MAX_HISTORY_MESSAGES,
  DEFAULT_MAX_HISTORY_CHARS,
  DEFAULT_NUM_CTX,
  DEFAULT_MAX_TOKENS,
  DEFAULT_TIMEOUT_MS,
};
