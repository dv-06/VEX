const { EventEmitter } = require("node:events");

const LifecycleState = {
  UNAVAILABLE: "UNAVAILABLE",
  IDLE: "IDLE",
  LOADING: "LOADING",
  READY: "READY",
  UNLOADING: "UNLOADING",
  ERROR: "ERROR",
};

const VALID_TRANSITIONS = {
  UNAVAILABLE: new Set(["IDLE", "ERROR", "UNAVAILABLE"]),
  IDLE: new Set(["UNAVAILABLE", "LOADING", "UNLOADING", "READY", "ERROR"]),
  LOADING: new Set(["READY", "ERROR", "IDLE", "UNLOADING", "UNAVAILABLE"]),
  READY: new Set([
    "READY",
    "UNLOADING",
    "LOADING",
    "IDLE",
    "ERROR",
    "UNAVAILABLE",
  ]),
  UNLOADING: new Set(["IDLE", "ERROR", "UNAVAILABLE"]),
  ERROR: new Set(["IDLE", "UNAVAILABLE", "LOADING", "UNLOADING"]),
};

class ModelLifecycleManager extends EventEmitter {
  constructor({
    ollamaClient,
    memoryBudget = null,
    idleTimeoutMs = 5 * 60 * 1000,
    unloadVerifyAttempts = 10,
    unloadVerifyIntervalMs = 250,
    keepAlive = "5m",
  }) {
    super();
    if (!ollamaClient) throw Error("OllamaClient is required.");
    this.ollamaClient = ollamaClient;
    this.memoryBudget = memoryBudget;
    this.idleTimeoutMs = idleTimeoutMs;
    this.unloadVerifyAttempts = unloadVerifyAttempts;
    this.unloadVerifyIntervalMs = unloadVerifyIntervalMs;
    this.keepAlive = keepAlive;

    this.state = LifecycleState.UNAVAILABLE;
    this.activeModel = null;
    this.lastError = "";
    this.busyTransition = false;
    this.idleTimer = null;
  }

  #transition(nextState, detail = {}) {
    const allowed = VALID_TRANSITIONS[this.state];
    if (allowed && !allowed.has(nextState)) {
      // Allow forced recovery to UNAVAILABLE/ERROR if needed, otherwise enforce FSM.
      if (!["UNAVAILABLE", "ERROR"].includes(nextState)) {
        throw Error(
          `Invalid lifecycle transition from ${this.state} to ${nextState}`,
        );
      }
    }
    this.state = nextState;
    if (
      nextState === LifecycleState.IDLE ||
      nextState === LifecycleState.UNAVAILABLE
    ) {
      this.activeModel = null;
    }
    const snapshot = this.getStatus();
    this.emit("state", { ...snapshot, ...detail });
    return snapshot;
  }

  getStatus() {
    return {
      state: this.state,
      activeModel: this.activeModel,
      lastError: this.lastError,
      busy: this.busyTransition,
      idleTimeoutMs: this.idleTimeoutMs,
    };
  }

  #clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  touchActivity() {
    this.#clearIdleTimer();
    if (
      this.state !== LifecycleState.READY ||
      !this.activeModel ||
      this.idleTimeoutMs <= 0
    ) {
      return;
    }
    const memStatus = this.memoryBudget?.getLatest()?.status;
    const timeout =
      memStatus === "warning"
        ? Math.min(this.idleTimeoutMs, 45000)
        : this.idleTimeoutMs;
    this.idleTimer = setTimeout(() => {
      if (this.state === LifecycleState.READY && !this.busyTransition) {
        this.unload("idle_timeout").catch(() => {});
      }
    }, timeout);
    this.idleTimer.unref?.();
  }

  async sync() {
    if (this.busyTransition) return this.getStatus();
    const status = await this.ollamaClient.getStatus();
    if (!status.running) {
      this.#clearIdleTimer();
      this.lastError = status.error || "";
      return this.#transition(LifecycleState.UNAVAILABLE);
    }
    try {
      const running = await this.ollamaClient.listRunning();
      this.lastError = "";
      if (running.length > 0) {
        if (
          this.state === LifecycleState.UNAVAILABLE ||
          this.state === LifecycleState.ERROR
        ) {
          this.#transition(LifecycleState.IDLE);
        }
        this.activeModel = running[0].name;
        const next = this.#transition(LifecycleState.READY);
        this.touchActivity();
        return next;
      }
      this.#clearIdleTimer();
      return this.#transition(LifecycleState.IDLE);
    } catch (error) {
      this.lastError = error.message;
      return this.#transition(LifecycleState.ERROR, { error: error.message });
    }
  }

  async #verifyUnloaded(targetName, signal) {
    for (let i = 0; i < this.unloadVerifyAttempts; i++) {
      signal?.throwIfAborted?.();
      const running = await this.ollamaClient.listRunning(signal);
      const stillPresent = targetName
        ? running.some((m) => m.name === targetName || m.model === targetName)
        : running.length > 0;
      if (!stillPresent) return true;
      await new Promise((r) => setTimeout(r, this.unloadVerifyIntervalMs));
    }
    return false;
  }

  async #unloadRunningInternal(reason = "manual", signal) {
    this.#clearIdleTimer();
    let running;
    try {
      running = await this.ollamaClient.listRunning(signal);
    } catch {
      this.activeModel = null;
      return this.#transition(LifecycleState.UNAVAILABLE, { reason });
    }

    if (!running.length) {
      this.lastError = "";
      return this.#transition(LifecycleState.IDLE, { reason });
    }

    if (this.state === LifecycleState.UNAVAILABLE) {
      this.#transition(LifecycleState.IDLE);
      this.activeModel = running[0].name;
    }

    this.#transition(LifecycleState.UNLOADING, {
      reason,
      models: running.map((m) => m.name),
    });

    for (const item of running) {
      await this.ollamaClient.unloadModel(item.name, signal);
      const confirmed = await this.#verifyUnloaded(item.name, signal);
      if (!confirmed) {
        const msg = `Ollama still reports ${item.name} loaded in /api/ps after unload attempt.`;
        this.lastError = msg;
        this.#transition(LifecycleState.ERROR, { error: msg, reason });
        throw Error(msg);
      }
    }

    this.lastError = "";
    this.activeModel = null;
    return this.#transition(LifecycleState.IDLE, { reason });
  }

  async unload(reason = "manual", signal) {
    if (this.busyTransition) {
      throw Error("A model load or unload transition is already in progress.");
    }
    this.busyTransition = true;
    try {
      return await this.#unloadRunningInternal(reason, signal);
    } finally {
      this.busyTransition = false;
    }
  }

  async load(
    modelName,
    { estimatedSizeBytes = 0, onProgress, signal, contextLength } = {},
  ) {
    if (!modelName) throw Error("Choose a local Ollama model first.");
    if (this.busyTransition) {
      throw Error("A model switch is already in progress.");
    }
    this.busyTransition = true;
    this.#clearIdleTimer();
    try {
      const conn = await this.ollamaClient.getStatus(signal);
      if (!conn.running) {
        this.lastError = conn.error;
        this.#transition(LifecycleState.UNAVAILABLE);
        throw Error(conn.error || "Ollama is not running.");
      }

      const running = await this.ollamaClient.listRunning(signal);
      const alreadyLoaded =
        !contextLength &&
        running.length === 1 &&
        (running[0].name === modelName || running[0].model === modelName);
      if (alreadyLoaded) {
        if (
          this.state === LifecycleState.UNAVAILABLE ||
          this.state === LifecycleState.ERROR
        ) {
          this.#transition(LifecycleState.IDLE);
        }
        this.activeModel = running[0].name;
        this.lastError = "";
        const snapshot = this.#transition(LifecycleState.READY);
        this.touchActivity();
        return snapshot;
      }

      if (running.length > 0) {
        await this.#unloadRunningInternal(`switch_to_${modelName}`, signal);
      } else if (this.state !== LifecycleState.IDLE) {
        this.#transition(LifecycleState.IDLE);
      }

      if (this.memoryBudget) {
        let sizeBytes = estimatedSizeBytes;
        if (!sizeBytes) {
          const models = await this.ollamaClient
            .listModels({ signal })
            .catch(() => []);
          const found = models.find((m) => m.name === modelName);
          if (found?.sizeBytes) sizeBytes = found.sizeBytes;
        }
        const check = await this.memoryBudget.canLoadModel(sizeBytes);
        if (!check.allowed) {
          this.lastError = check.reason;
          this.#transition(LifecycleState.ERROR, { error: check.reason });
          const error = Error(check.reason);
          error.code = "MEMORY_BLOCKED";
          throw error;
        }
      }

      this.activeModel = modelName;
      this.#transition(LifecycleState.LOADING, { model: modelName });
      onProgress?.({ stage: "loading", model: modelName });

      await this.ollamaClient.loadModel(
        modelName,
        { keepAlive: this.keepAlive, onProgress, numCtx: contextLength },
        signal,
      );

      const postRunning = await this.ollamaClient.listRunning(signal);
      const loadedEntry = postRunning.find(
        (m) => m.name === modelName || m.model === modelName,
      );
      if (!loadedEntry || (contextLength && postRunning.length !== 1)) {
        const msg = `Model ${modelName} did not appear in Ollama /api/ps after loading.`;
        this.lastError = msg;
        this.activeModel = null;
        this.#transition(LifecycleState.ERROR, { error: msg });
        throw Error(msg);
      }

      this.activeModel = loadedEntry.name;
      this.lastError = "";
      const readySnapshot = this.#transition(LifecycleState.READY);
      this.touchActivity();
      return readySnapshot;
    } catch (error) {
      if (
        this.state !== LifecycleState.UNAVAILABLE &&
        this.state !== LifecycleState.ERROR
      ) {
        this.lastError = error.message;
        this.activeModel = null;
        this.#transition(LifecycleState.ERROR, { error: error.message });
      }
      throw error;
    } finally {
      this.busyTransition = false;
    }
  }

  async ensureLoaded(modelName, options = {}) {
    if (
      !options.contextLength &&
      this.state === LifecycleState.READY &&
      this.activeModel === modelName &&
      !this.busyTransition
    ) {
      this.touchActivity();
      return this.getStatus();
    }
    return this.load(modelName, options);
  }

  async shutdownUnload(timeoutMs = 1500) {
    this.#clearIdleTimer();
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const running = await this.ollamaClient.listRunning(signal);
      for (const m of running) {
        await this.ollamaClient.unloadModel(m.name, signal);
      }
      this.activeModel = null;
      this.state = LifecycleState.IDLE;
    } catch {}
  }
}

module.exports = { ModelLifecycleManager, LifecycleState };
