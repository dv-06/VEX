const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { languageInstructions } = require("../languages");
const { OllamaClient } = require("./ollama-client");
const { MemoryBudgetManager } = require("./memory-budget");
const { ModelLifecycleManager } = require("./model-lifecycle");
const { InferenceManager } = require("./inference");
const { VexStore } = require("./store");

function dirBytes(dir, depth = 0) {
  if (!dir || depth > 3) return 0;
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isFile()) total += fs.statSync(full).size;
      else if (entry.isDirectory()) total += dirBytes(full, depth + 1);
    }
  } catch {}
  return total;
}

function buildSystemPrompt({
  mode,
  language = "auto",
  preferences,
  approvedMemories = [],
  contextText = "",
}) {
  const parts = [
    "You are VEX, a helpful, concise, local-first macOS desktop assistant running locally on Apple Silicon via Ollama.",
    "For informational questions, answer directly and accurately. Supported desktop actions are orchestrated by VEX's agent system; never pretend you performed an action on screen if only text generation ran.",
    languageInstructions(language),
  ];
  if (mode === "study") {
    parts.push(
      "Mode: Study assistant. Focus on clear explanations, key concepts, and structured summaries.",
    );
  } else if (mode === "developer") {
    parts.push(
      "Mode: Developer assistant. Focus on precise engineering answers, debugging, and clean code explanations.",
    );
  }
  if (preferences && preferences.trim()) {
    parts.push("User preferences:\n" + preferences.trim());
  }
  if (approvedMemories.length) {
    parts.push(
      "Approved user notes:\n" +
        approvedMemories
          .slice(0, 8)
          .map((m) => "- " + m.content)
          .join("\n"),
    );
  }
  if (contextText && contextText.trim()) {
    parts.push("Attached local context:\n" + contextText.trim().slice(0, 6000));
  }
  return parts.join("\n\n");
}

class AICoordinator extends EventEmitter {
  constructor({
    userDataDir,
    dbPath = path.join(userDataDir, "vex.db"),
    getAppMetrics = () => [],
    getExtraPids = () => [],
    secureInputActive = () => false,
    ollamaClient = null,
    memoryBudget = null,
    lifecycle = null,
    inference = null,
    store = null,
    getConfiguredModel = () => "",
    getPreferences = () => "",
    getLanguage = () => "auto",
  }) {
    super();
    this.userDataDir = userDataDir;
    this.getConfiguredModel = getConfiguredModel;
    this.getPreferences = getPreferences;
    this.getLanguage = getLanguage;

    this.ollamaClient = ollamaClient || new OllamaClient();
    this.store =
      store ||
      new VexStore(dbPath, {
        secureInputActive,
      });

    this.lifecycle =
      lifecycle ||
      new ModelLifecycleManager({
        ollamaClient: this.ollamaClient,
      });

    this.memoryBudget =
      memoryBudget ||
      new MemoryBudgetManager({
        getAppMetrics,
        getExtraPids,
        ollamaClient: this.ollamaClient,
        onLimitExceeded: async () => {
          this.inference?.cancelActive(
            "Stopped because estimated workload memory reached the 6.4 GB hard limit.",
          );
          await this.lifecycle.unload("hard_memory_limit").catch(() => {});
        },
      });

    this.lifecycle.memoryBudget = this.memoryBudget;

    this.inference =
      inference ||
      new InferenceManager({
        ollamaClient: this.ollamaClient,
        lifecycle: this.lifecycle,
        memoryBudget: this.memoryBudget,
      });

    this.lifecycle.on("state", (s) => this.emit("modelState", s));
    this.memoryBudget.on("sample", (m) => this.emit("memorySample", m));
    this.memoryBudget.on("warning", (m) => this.emit("memoryWarning", m));
    this.memoryBudget.on("blocked", (m) => this.emit("memoryBlocked", m));
  }

  async init() {
    this.memoryBudget.start();
    await this.lifecycle.sync().catch(() => {});
  }

  async shutdown() {
    this.inference.cancelActive("Application quitting");
    this.memoryBudget.stop();
    await this.lifecycle.shutdownUnload(1500).catch(() => {});
    this.store.close();
  }

  async getStatus() {
    const [ollama, lifecycle, memory] = await Promise.all([
      this.ollamaClient.getStatus(),
      this.lifecycle.sync(),
      this.memoryBudget.sample(),
    ]);
    return {
      ollama,
      lifecycle,
      memory,
      configuredModel: this.getConfiguredModel(),
    };
  }

  async refreshModels({ includeDetails = true } = {}) {
    const status = await this.ollamaClient.getStatus();
    const lifecycle = await this.lifecycle.sync();
    if (!status.running) {
      return {
        status,
        lifecycle,
        models: [],
        error: status.error,
      };
    }
    try {
      const models = await this.ollamaClient.listModels({ includeDetails });
      return {
        status,
        lifecycle,
        models,
        error: models.length ? "" : "No local models installed in Ollama yet.",
      };
    } catch (error) {
      return {
        status,
        lifecycle,
        models: [],
        error: error.message,
      };
    }
  }

  async loadModel(modelName, onProgress) {
    if (this.inference.isBusy())
      throw Error("Wait for the current inference and release to finish.");
    if (!modelName) throw Error("Choose an installed local model first.");
    const models = await this.ollamaClient
      .listModels({ includeDetails: false })
      .catch(() => []);
    const entry = models.find((m) => m.name === modelName);
    if (this.inference.isBusy())
      throw Error("Wait for the current inference and release to finish.");
    const snapshot = await this.lifecycle.load(modelName, {
      estimatedSizeBytes: entry?.sizeBytes || 0,
      onProgress,
    });
    const memory = await this.memoryBudget.sample({ force: true });
    return { lifecycle: snapshot, memory };
  }

  async unloadModel() {
    if (this.inference.isBusy())
      throw Error("Stop the current inference before unloading.");
    const snapshot = await this.lifecycle.unload("manual");
    const memory = await this.memoryBudget.sample({ force: true });
    return { lifecycle: snapshot, memory };
  }

  async getMemoryStatus({ force = false } = {}) {
    return this.memoryBudget.sample({ force });
  }

  getStorageInfo() {
    const dbStats = this.store.getStorageStats();
    const ollamaStorage = this.ollamaClient.getStorageLocation();
    return {
      userDataPath: this.userDataDir,
      userDataBytes: dirBytes(this.userDataDir),
      database: dbStats,
      ollamaModels: ollamaStorage,
    };
  }

  listConversations(limit = 50) {
    return this.store.listConversations(limit);
  }

  createConversation(opts = {}) {
    return this.store.createConversation({
      ...opts,
      modelName: opts.modelName || this.getConfiguredModel() || null,
    });
  }

  getConversation(id) {
    return this.store.getConversation(id);
  }

  deleteConversation(id) {
    this.store.deleteConversation(id);
    return { deleted: true, id };
  }

  listMemories(scope = null) {
    return this.store.listMemories(scope);
  }

  saveApprovedMemory(opts) {
    return this.store.saveApprovedMemory(opts);
  }

  deleteMemory(id) {
    this.store.deleteMemory(id);
    return { deleted: true, id };
  }

  cancelInference(reason) {
    return this.inference.cancelActive(reason);
  }

  async sendChat(
    {
      conversationId,
      prompt,
      mode = "home",
      model,
      contextText = "",
      clientRequestId = null,
      ephemeral = false,
      contextLength,
      maxTokens,
    },
    onStreamEvent,
  ) {
    const selectedModel = model || this.getConfiguredModel();
    if (!selectedModel) {
      throw Error(
        "Select an installed Ollama model in Settings → AI Models first.",
      );
    }

    let conv = conversationId
      ? this.store.getConversation(conversationId)
      : null;
    if (!conv && !ephemeral) {
      conv = this.store.createConversation({
        title: prompt.trim().slice(0, 64),
        mode,
        modelName: selectedModel,
      });
    }

    const priorHistory = conv ? conv.messages : [];
    let assistantMsgId = null;

    if (!ephemeral && conv) {
      this.store.addMessage({
        conversationId: conv.id,
        role: "user",
        content: prompt.trim(),
        modelName: selectedModel,
        status: "complete",
        clientRequestId,
      });
      if (conv.messages.length === 0 && conv.title === "New conversation") {
        this.store.updateConversationTitle(conv.id, prompt.trim().slice(0, 64));
      }
      const placeholder = this.store.addMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "",
        modelName: selectedModel,
        status: "streaming",
      });
      assistantMsgId = placeholder.id;
    }

    const approvedMemories = this.store.listMemories(
      ["study", "developer"].includes(mode) ? mode : "global",
      8,
    );
    const systemPrompt = buildSystemPrompt({
      mode,
      language: this.getLanguage(),
      preferences: this.getPreferences(),
      approvedMemories,
      contextText,
    });

    let lastText = "";
    try {
      const result = await this.inference.generate(
        {
          model: selectedModel,
          prompt,
          history: priorHistory,
          systemPrompt,
          contextLength,
          maxTokens,
        },
        (evt) => {
          if (typeof evt.fullText === "string") lastText = evt.fullText;
          onStreamEvent?.({
            type: "delta",
            conversationId: conv?.id || null,
            messageId: assistantMsgId,
            model: selectedModel,
            delta: evt.delta || "",
            fullText: evt.fullText || "",
            done: !!evt.done,
          });
        },
      );

      if (assistantMsgId) {
        this.store.updateMessage(assistantMsgId, {
          content: result.text,
          status: "complete",
          tokenCount: result.evalCount,
          latencyMs: result.latencyMs,
        });
      }

      const finalPayload = {
        type: "done",
        conversationId: conv?.id || null,
        messageId: assistantMsgId,
        model: selectedModel,
        text: result.text,
        evalCount: result.evalCount,
        latencyMs: result.latencyMs,
      };
      onStreamEvent?.(finalPayload);
      return finalPayload;
    } catch (error) {
      const status = error.cancelled ? "cancelled" : "error";
      const content =
        lastText ||
        (error.cancelled ? "[Cancelled]" : `Error: ${error.message}`);
      if (assistantMsgId) {
        this.store.updateMessage(assistantMsgId, {
          content,
          status,
        });
      }
      onStreamEvent?.({
        type: "error",
        conversationId: conv?.id || null,
        messageId: assistantMsgId,
        model: selectedModel,
        cancelled: !!error.cancelled,
        message: error.message,
        partialText: lastText,
      });
      throw error;
    }
  }
}

module.exports = { AICoordinator, buildSystemPrompt };
