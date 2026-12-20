const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { endpoint, localModel, timeoutError } = require("../local-services");

const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const DEFAULT_CHAT_TIMEOUT_MS = 120000;
const MAX_STREAM_BYTES = 4 * 1024 * 1024;

function isLoopbackUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(
      parsed.hostname.toLowerCase(),
    );
  } catch {
    return false;
  }
}

function sumDirectoryBytes(dir, maxDepth = 4, depth = 0) {
  if (!dir || depth > maxDepth) return 0;
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isFile()) total += fs.statSync(full).size;
      else if (entry.isDirectory())
        total += sumDirectoryBytes(full, maxDepth, depth + 1);
    }
  } catch {
    return total;
  }
  return total;
}

function extractContextLength(modelInfo) {
  if (!modelInfo || typeof modelInfo !== "object") return null;
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith(".context_length") && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function defaultInstalledProbe() {
  const candidates = [
    "/opt/homebrew/bin/ollama",
    "/usr/local/bin/ollama",
    "/Applications/Ollama.app/Contents/Resources/ollama",
  ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return { installed: true, binaryPath: bin };
  }
  try {
    const found = execFileSync("which", ["ollama"], {
      encoding: "utf8",
      timeout: 1500,
    }).trim();
    if (found) return { installed: true, binaryPath: found };
  } catch {}
  return { installed: false, binaryPath: "" };
}

class OllamaClient {
  constructor({
    request = fetch,
    env = process.env,
    baseUrl,
    probeInstalled = defaultInstalledProbe,
    fsImpl = fs,
  } = {}) {
    if (baseUrl !== undefined && !isLoopbackUrl(baseUrl)) {
      throw Error(
        "Remote Ollama hosts are disabled. Only loopback endpoints (127.0.0.1 / localhost) are permitted.",
      );
    }
    this.request = request;
    this.env = env;
    this.customBaseUrl = baseUrl ? baseUrl.replace(/\/+$/, "") : null;
    this.probeInstalled = probeInstalled;
    this.fs = fsImpl;
    this.detailsCache = new Map();
  }

  getBaseUrl() {
    if (this.customBaseUrl) return this.customBaseUrl;
    return endpoint("ollama", this.env);
  }

  getStorageLocation() {
    const configured = (this.env.OLLAMA_MODELS || "").trim();
    const targetPath =
      configured || path.join(os.homedir(), ".ollama", "models");
    const exists = this.fs.existsSync(targetPath);
    const externalMount = targetPath.startsWith("/Volumes/");
    let volumeMounted = true;
    if (externalMount) {
      const parts = targetPath.split("/").filter(Boolean);
      const mountRoot = parts.length >= 2 ? `/${parts[0]}/${parts[1]}` : "/";
      volumeMounted = this.fs.existsSync(mountRoot);
    }
    const sizeBytes = exists ? sumDirectoryBytes(targetPath) : 0;
    return {
      path: targetPath,
      exists,
      configuredViaEnv: Boolean(configured),
      externalVolume: externalMount,
      volumeMounted,
      sizeBytes,
    };
  }

  async #fetchJson(
    route,
    { data, signal, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, timeoutLabel } = {},
  ) {
    const url = this.getBaseUrl() + route;
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);

    const res = await this.request(url, {
      ...(data !== undefined
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }
        : { method: "GET" }),
      redirect: "error",
      signal: reqSignal,
    }).catch((error) => {
      if (timeoutLabel) {
        throw timeoutError(error, signal, timeoutMs, timeoutLabel);
      }
      if (error?.name === "TimeoutError" && !signal?.aborted) {
        throw Error(
          `Ollama timed out after ${Math.round(timeoutMs / 1000)}s on ${route}.`,
        );
      }
      throw error;
    });

    if (!res.ok) {
      let detail = "";
      try {
        const errBody = await res.json();
        if (typeof errBody?.error === "string") detail = ": " + errBody.error;
      } catch {}
      throw Error(`Ollama returned HTTP ${res.status}${detail}`);
    }

    try {
      return await res.json();
    } catch {
      throw Error(`Ollama returned malformed JSON from ${route}.`);
    }
  }

  async getStatus(signal) {
    const install = this.probeInstalled();
    const storage = this.getStorageLocation();
    const baseUrl = this.getBaseUrl();
    try {
      const data = await this.#fetchJson("/api/version", {
        signal,
        timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      });
      return {
        installed: install.installed,
        binaryPath: install.binaryPath,
        running: true,
        endpoint: baseUrl,
        version: typeof data?.version === "string" ? data.version : "",
        error: "",
        storage,
      };
    } catch (error) {
      return {
        installed: install.installed,
        binaryPath: install.binaryPath,
        running: false,
        endpoint: baseUrl,
        version: "",
        error: install.installed
          ? "Ollama is not running on " +
            baseUrl +
            ". Start it with `ollama serve`."
          : "Ollama was not detected on this Mac.",
        detail: error?.message || "",
        storage,
      };
    }
  }

  async listModels({ includeDetails = false, signal } = {}) {
    const list = await this.#fetchJson("/api/tags", {
      signal,
      timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
    });
    const rawModels = Array.isArray(list?.models) ? list.models : [];
    const normalized = rawModels
      .filter(
        (m) =>
          m &&
          typeof m === "object" &&
          localModel(m.name) &&
          !m.remote_host &&
          !m.remote_model,
      )
      .map((m) => ({
        name: m.name,
        sizeBytes: Number.isFinite(m.size) ? m.size : 0,
        modifiedAt: typeof m.modified_at === "string" ? m.modified_at : "",
        digest: typeof m.digest === "string" ? m.digest : "",
        family: m.details?.family || "",
        families: Array.isArray(m.details?.families) ? m.details.families : [],
        parameterSize: m.details?.parameter_size || "",
        quantizationLevel: m.details?.quantization_level || "",
        capabilities: [],
      }));

    if (includeDetails && normalized.length) {
      const detailResults = await Promise.allSettled(
        normalized.map((entry) => this.getModelDetails(entry.name, signal)),
      );
      for (let i = 0; i < normalized.length; i++) {
        if (detailResults[i].status === "fulfilled") {
          const det = detailResults[i].value;
          normalized[i].capabilities = det.capabilities;
          normalized[i].contextLength = det.contextLength;
          if (!normalized[i].parameterSize)
            normalized[i].parameterSize = det.parameterSize;
          if (!normalized[i].quantizationLevel)
            normalized[i].quantizationLevel = det.quantizationLevel;
          if (!normalized[i].family) normalized[i].family = det.family;
        }
      }
    }
    return normalized;
  }

  async getModelDetails(model, signal) {
    if (!localModel(model)) {
      throw Error("Invalid or non-local Ollama model tag.");
    }
    const cached = this.detailsCache.get(model);
    if (cached) return cached;

    const info = await this.#fetchJson("/api/show", {
      data: { model },
      signal,
      timeoutMs: 5000,
    });
    if (info?.remote_host || info?.remote_model) {
      throw Error("Ollama cloud models are disabled in local mode.");
    }
    const capabilities = Array.isArray(info?.capabilities)
      ? info.capabilities.filter((c) => typeof c === "string")
      : [];
    const result = {
      name: model,
      capabilities,
      supportsVision: capabilities.includes("vision"),
      supportsTools: capabilities.includes("tools"),
      supportsThinking: capabilities.includes("thinking"),
      family: info?.details?.family || "",
      families: Array.isArray(info?.details?.families)
        ? info.details.families
        : [],
      parameterSize: info?.details?.parameter_size || "",
      quantizationLevel: info?.details?.quantization_level || "",
      contextLength: extractContextLength(info?.model_info),
    };
    this.detailsCache.set(model, result);
    return result;
  }

  clearDetailsCache(model) {
    if (model) this.detailsCache.delete(model);
    else this.detailsCache.clear();
  }

  async listRunning(signal) {
    const data = await this.#fetchJson("/api/ps", {
      signal,
      timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
    });
    const models = Array.isArray(data?.models) ? data.models : [];
    return models
      .filter(
        (m) =>
          m && typeof m === "object" && typeof (m.name || m.model) === "string",
      )
      .map((m) => ({
        name: m.name || m.model,
        model: m.model || m.name,
        sizeBytes: Number.isFinite(m.size) ? m.size : 0,
        sizeVramBytes: Number.isFinite(m.size_vram) ? m.size_vram : 0,
        expiresAt: typeof m.expires_at === "string" ? m.expires_at : "",
        contextLength: Number.isFinite(m.context_length)
          ? m.context_length
          : null,
      }));
  }

  async loadModel(
    model,
    { keepAlive = "5m", numCtx, onProgress } = {},
    signal,
  ) {
    if (!localModel(model)) {
      throw Error("Invalid or non-local Ollama model tag.");
    }
    onProgress?.({
      stage: "loading",
      model,
      message: `Loading ${model} into memory…`,
    });
    const data = await this.#fetchJson("/api/chat", {
      data: {
        model,
        messages: [],
        keep_alive: keepAlive,
        stream: false,
        ...(numCtx ? { options: { num_ctx: numCtx } } : {}),
      },
      signal,
      timeoutMs: DEFAULT_CHAT_TIMEOUT_MS,
      timeoutLabel: "Loading the local model took more than {seconds} seconds.",
    });
    onProgress?.({ stage: "ready", model, message: `${model} is loaded.` });
    return data;
  }

  async unloadModel(model, signal) {
    if (!model) return { unloaded: true };
    if (!localModel(model)) {
      throw Error("Invalid or non-local Ollama model tag.");
    }
    return this.#fetchJson("/api/chat", {
      data: {
        model,
        messages: [],
        keep_alive: 0,
        stream: false,
      },
      signal,
      timeoutMs: 10000,
    });
  }

  async chatStream(
    {
      model,
      messages,
      options = {},
      format,
      requireComplete = false,
      keepAlive = "5m",
      think = false,
      timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
    },
    onEvent,
    signal,
  ) {
    if (!localModel(model)) {
      throw Error("Invalid or non-local Ollama model tag.");
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      throw Error("Cannot run inference without messages.");
    }

    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);

    const payload = {
      model,
      messages,
      stream: true,
      think,
      keep_alive: keepAlive,
      ...(format ? { format } : {}),
      ...(Object.keys(options).length ? { options } : {}),
    };

    const res = await this.request(this.getBaseUrl() + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: reqSignal,
    }).catch((error) => {
      throw timeoutError(
        error,
        signal,
        timeoutMs,
        "The local model took more than {seconds} seconds to respond.",
      );
    });

    if (!res.ok) {
      let detail = "";
      try {
        const errData = await res.json();
        if (typeof errData?.error === "string") detail = ": " + errData.error;
      } catch {}
      throw Error(`Ollama returned HTTP ${res.status}${detail}`);
    }

    // Fallback gracefully if a mock or older proxy returns non-streaming JSON.
    const contentType = res.headers?.get?.("content-type") || "";
    if (contentType.includes("application/json") || !res.body?.getReader) {
      let data;
      try {
        data = await res.json();
      } catch {
        throw Error("Invalid Ollama JSON response.");
      }
      if (data?.error) throw Error(String(data.error));
      if (requireComplete && data?.done !== true)
        throw Error("Ollama did not complete the structured response.");
      const text =
        typeof data?.message?.content === "string" ? data.message.content : "";
      const summary = {
        text,
        done: true,
        doneReason: data?.done_reason || "stop",
        evalCount: data?.eval_count ?? null,
        promptEvalCount: data?.prompt_eval_count ?? null,
        totalDurationMs:
          typeof data?.total_duration === "number"
            ? Math.round(data.total_duration / 1e6)
            : null,
      };
      onEvent?.({ delta: text, fullText: text, ...summary });
      return summary;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const cancelReader = () => reader.cancel().catch(() => {});
    reqSignal.addEventListener("abort", cancelReader, { once: true });

    let totalBytes = 0;
    let partial = "";
    let fullText = "";
    let finalMeta = null;

    const processLine = (rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      let packet;
      try {
        packet = JSON.parse(trimmed);
      } catch {
        throw Error("Ollama sent malformed NDJSON in the response stream.");
      }
      if (packet?.error) throw Error(String(packet.error));
      const delta =
        typeof packet?.message?.content === "string"
          ? packet.message.content
          : typeof packet?.response === "string"
            ? packet.response
            : "";
      if (delta) fullText += delta;
      if (packet?.done === true) {
        finalMeta = {
          doneReason: packet.done_reason || "stop",
          evalCount: packet.eval_count ?? null,
          promptEvalCount: packet.prompt_eval_count ?? null,
          totalDurationMs:
            typeof packet.total_duration === "number"
              ? Math.round(packet.total_duration / 1e6)
              : null,
        };
      }
      if (delta || packet?.done === true) {
        onEvent?.({
          delta,
          fullText,
          done: packet?.done === true,
          doneReason: packet?.done_reason || null,
          evalCount: packet?.eval_count ?? null,
        });
      }
    };

    try {
      while (true) {
        reqSignal.throwIfAborted();
        const { done, value } = await reader.read();
        reqSignal.throwIfAborted();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_STREAM_BYTES) {
          throw Error(
            "The local model stream exceeded the maximum response size.",
          );
        }
        const chunkText = decoder.decode(value, { stream: true });
        if (!chunkText) continue;
        const lines = (partial + chunkText).split(/\r?\n/);
        partial = lines.pop() ?? "";
        for (const line of lines) processLine(line);
      }
      const tail = partial + decoder.decode();
      if (tail.trim()) processLine(tail);
    } catch (error) {
      throw timeoutError(
        error,
        signal,
        timeoutMs,
        "The local model took more than {seconds} seconds to respond.",
      );
    } finally {
      reqSignal.removeEventListener("abort", cancelReader);
      cancelReader();
      reader.releaseLock();
    }

    if (!finalMeta) {
      throw Error("The local model stream ended before completion.");
    }
    return {
      text: fullText,
      done: true,
      ...finalMeta,
    };
  }
}

module.exports = { OllamaClient, isLoopbackUrl, sumDirectoryBytes };
