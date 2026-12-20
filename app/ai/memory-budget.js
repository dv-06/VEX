const { EventEmitter } = require("node:events");
const { execFile } = require("node:child_process");
const os = require("node:os");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const GB_BYTES = 1_000_000_000;
const WARN_THRESHOLD_BYTES = Math.round(5.5 * GB_BYTES);
const HARD_LIMIT_BYTES = Math.round(6.4 * GB_BYTES);
const RECOVERY_CEILING_BYTES = Math.round(6.0 * GB_BYTES);
const PRELOAD_OVERHEAD_MULTIPLIER = 1.2;

function parseSizeToken(numStr, unitStr) {
  const num = Number(numStr);
  if (!Number.isFinite(num) || num < 0) return 0;
  const unit = (unitStr || "B").toUpperCase();
  if (unit === "B") return Math.round(num);
  if (unit === "KB" || unit === "KIB") return Math.round(num * 1024);
  if (unit === "MB" || unit === "MIB") return Math.round(num * 1024 * 1024);
  if (unit === "GB" || unit === "GIB")
    return Math.round(num * 1024 * 1024 * 1024);
  return 0;
}

function parseFootprintOutput(output) {
  if (typeof output !== "string") return null;
  const matches = [
    ...output.matchAll(/phys_footprint:\s*([\d.]+)\s*([KMG]?i?B)/gi),
  ];
  if (!matches.length) return null;
  let total = 0;
  for (const m of matches) {
    total += parseSizeToken(m[1], m[2]);
  }
  return total;
}

async function defaultFootprintProbe(pids) {
  if (!Array.isArray(pids) || !pids.length || process.platform !== "darwin") {
    return null;
  }
  let sum = 0;
  let measured = 0;
  await Promise.all(
    pids.slice(0, 12).map(async (pid) => {
      try {
        const { stdout } = await execFileAsync(
          "/usr/bin/footprint",
          ["-p", String(pid)],
          {
            timeout: 1500,
            maxBuffer: 256 * 1024,
          },
        );
        const bytes = parseFootprintOutput(stdout);
        if (bytes !== null) {
          sum += bytes;
          measured++;
        }
      } catch {}
    }),
  );
  return measured === pids.length
    ? { bytes: sum, measuredCount: measured, method: "footprint" }
    : null;
}

async function defaultOllamaPidsProbe() {
  if (process.platform !== "darwin") return [];
  try {
    const { stdout } = await execFileAsync("pgrep", ["-f", "ollama"], {
      timeout: 1000,
    });
    return stdout
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

async function defaultPsRssProbe(pids) {
  if (!Array.isArray(pids) || !pids.length) return 0;
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-o", "rss=", "-p", pids.join(",")],
      {
        timeout: 1000,
      },
    );
    return stdout
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .reduce((sum, kb) => sum + kb * 1024, 0);
  } catch {
    return 0;
  }
}

// Include browser renderers and native helpers absent from Electron metrics.
async function descendantPids(roots) {
  if (process.platform !== "darwin" || !roots.length) return roots;
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid="], {
    timeout: 1000,
  });
  const children = new Map();
  for (const row of stdout.trim().split("\n")) {
    const [pid, parent] = row.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  const tree = new Set(roots);
  for (const pid of tree)
    for (const child of children.get(pid) || []) tree.add(child);
  return [...tree];
}

async function defaultPressureProbe() {
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("memory_pressure", ["-Q"], {
        timeout: 1200,
      });
      const m = /System-wide memory free percentage:\s*(\d+)%/i.exec(stdout);
      if (m) {
        const freePct = Number(m[1]);
        const level =
          freePct <= 8 ? "critical" : freePct <= 15 ? "warn" : "normal";
        return { freePct, level, source: "memory_pressure" };
      }
    } catch {}
  }
  const total = os.totalmem() || 1;
  const freePct = Math.round((os.freemem() / total) * 100);
  const level = freePct <= 8 ? "critical" : freePct <= 15 ? "warn" : "normal";
  return { freePct, level, source: "os_freemem" };
}

class MemoryBudgetManager extends EventEmitter {
  constructor({
    getAppMetrics = () => [],
    getExtraPids = () => [],
    ollamaClient = null,
    footprintProbe = defaultFootprintProbe,
    ollamaPidsProbe = defaultOllamaPidsProbe,
    psRssProbe = defaultPsRssProbe,
    pressureProbe = defaultPressureProbe,
    pollIntervalMs = 5000,
    warnThresholdBytes = WARN_THRESHOLD_BYTES,
    hardLimitBytes = HARD_LIMIT_BYTES,
    recoveryCeilingBytes = RECOVERY_CEILING_BYTES,
    onLimitExceeded = null,
  } = {}) {
    super();
    this.getAppMetrics = getAppMetrics;
    this.getExtraPids = getExtraPids;
    this.ollamaClient = ollamaClient;
    this.footprintProbe = footprintProbe;
    this.ollamaPidsProbe = ollamaPidsProbe;
    this.psRssProbe = psRssProbe;
    this.pressureProbe = pressureProbe;
    this.pollIntervalMs = pollIntervalMs;
    this.warnThresholdBytes = warnThresholdBytes;
    this.hardLimitBytes = hardLimitBytes;
    this.recoveryCeilingBytes = recoveryCeilingBytes;
    this.onLimitExceeded = onLimitExceeded;

    this.timer = null;
    this.inFlight = null;
    this.lastSample = null;
    this.lastSampleAt = 0;
    this.isBlocked = false;
    this.enforcing = false;
  }

  start() {
    if (this.timer) return;
    this.sample({ force: true }).catch(() => {});
    this.timer = setInterval(() => {
      this.sample().catch(() => {});
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getLatest() {
    return this.lastSample;
  }

  async sample({ force = false } = {}) {
    const now = Date.now();
    if (
      !force &&
      this.lastSample &&
      now - this.lastSampleAt < Math.min(2500, this.pollIntervalMs)
    ) {
      return this.lastSample;
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.#collectSample().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async #collectSample() {
    const metrics = this.getAppMetrics() || [];
    const extraPids = (this.getExtraPids?.() || []).filter(
      (p) => Number.isInteger(p) && p > 0,
    );
    const roots = [
      ...new Set([
        ...metrics
          .map((m) => m.pid)
          .filter((p) => Number.isInteger(p) && p > 0),
        ...extraPids,
      ]),
    ];
    const electronPids = await descendantPids(roots).catch(() => roots);
    const electronWorkingSetBytes = metrics.reduce(
      (sum, m) => sum + (m.memory?.workingSetSize || 0) * 1024,
      0,
    );

    const [electronFootprint, ollamaPids, runningModels, pressure] =
      await Promise.all([
        this.footprintProbe(electronPids).catch(() => null),
        this.ollamaPidsProbe().catch(() => []),
        this.ollamaClient
          ? this.ollamaClient.listRunning().catch(() => null)
          : Promise.resolve(null),
        this.pressureProbe().catch(() => ({
          freePct: null,
          level: "normal",
          source: "unavailable",
        })),
      ]);

    let electronBytes = electronWorkingSetBytes;
    let electronMethod = "working_set_upper_bound";
    if (electronFootprint && Number.isFinite(electronFootprint.bytes)) {
      electronBytes = electronFootprint.bytes;
      electronMethod = electronFootprint.method || "footprint";
    }

    if (!electronFootprint) {
      const uncounted = electronPids.filter(
        (pid) => !metrics.some((m) => m.pid === pid),
      );
      if (uncounted.length)
        electronBytes += await this.psRssProbe(uncounted).catch(() => 0);
    }
    let ollamaProcessBytes = 0;
    let ollamaMethod = ollamaPids.length ? "unavailable" : "not_running";
    if (ollamaPids.length) {
      const ollamaFp = await this.footprintProbe(ollamaPids).catch(() => null);
      if (ollamaFp && Number.isFinite(ollamaFp.bytes)) {
        ollamaProcessBytes = ollamaFp.bytes;
        ollamaMethod = ollamaFp.method || "footprint";
      } else {
        const rss = await this.psRssProbe(ollamaPids).catch(() => 0);
        ollamaProcessBytes = rss;
        ollamaMethod = rss > 0 ? "rss_upper_bound" : "unavailable";
      }
    }

    const activeModels = Array.isArray(runningModels) ? runningModels : [];
    const modelResidencyBytes = activeModels.reduce(
      (sum, m) => sum + (m.sizeBytes || 0),
      0,
    );
    const modelVramBytes = activeModels.reduce(
      (sum, m) => sum + (m.sizeVramBytes || 0),
      0,
    );
    const activeModelName = activeModels[0]?.name || "";

    // Unified Apple Silicon memory shares Ollama process allocations with reported
    // model weights. Taking max() avoids double-counting the same pages.
    const ollamaAttributedBytes = Math.max(
      ollamaProcessBytes,
      modelResidencyBytes,
    );
    const estimatedCombinedBytes = electronBytes + ollamaAttributedBytes;

    const criticalPressure = pressure?.level === "critical";
    const warnPressure = pressure?.level === "warn";

    let status = "normal";
    if (this.isBlocked) {
      if (
        estimatedCombinedBytes >= this.recoveryCeilingBytes ||
        criticalPressure
      ) {
        status = "blocked";
      } else {
        this.isBlocked = false;
        this.emit("recovered", { estimatedCombinedBytes });
      }
    }

    if (estimatedCombinedBytes >= this.hardLimitBytes || criticalPressure) {
      status = "blocked";
      this.isBlocked = true;
    } else if (
      status !== "blocked" &&
      (estimatedCombinedBytes >= this.warnThresholdBytes || warnPressure)
    ) {
      status = "warning";
    }

    const contributors = [
      {
        id: "electron",
        label: "VEX Electron App",
        bytes: electronBytes,
        method: electronMethod,
        processCount: electronPids.length,
      },
      {
        id: "ollama_process",
        label: "Ollama Process",
        bytes: ollamaProcessBytes,
        method: ollamaMethod,
        processCount: ollamaPids.length,
      },
      {
        id: "model_residency",
        label: activeModelName
          ? `Model (${activeModelName})`
          : "Active Model Residency",
        bytes: modelResidencyBytes,
        vramBytes: modelVramBytes,
        method: runningModels === null ? "ollama_offline" : "api_ps",
      },
    ];

    const snapshot = {
      timestamp: Date.now(),
      isEstimate: true,
      monitoringActive: true,
      electronBytes,
      electronMethod,
      electronProcessCount: metrics.length,
      ollamaProcessBytes,
      ollamaMethod,
      ollamaProcessCount: ollamaPids.length,
      modelResidencyBytes,
      modelVramBytes,
      activeModelName,
      ollamaAttributedBytes,
      estimatedCombinedBytes,
      warnThresholdBytes: this.warnThresholdBytes,
      hardLimitBytes: this.hardLimitBytes,
      recoveryCeilingBytes: this.recoveryCeilingBytes,
      status,
      systemPressure: pressure,
      contributors,
      uncertaintyNote:
        "Apple Silicon unifies CPU/GPU allocations; combined usage uses non-overlapping max(Ollama process, /api/ps model) plus Electron footprint and is an engineering estimate, not a hardware-enforced quota.",
    };

    this.lastSample = snapshot;
    this.lastSampleAt = snapshot.timestamp;
    this.emit("sample", snapshot);

    if (status === "warning") {
      this.emit("warning", snapshot);
    } else if (status === "blocked") {
      this.emit("blocked", snapshot);
      if (this.onLimitExceeded && !this.enforcing && activeModels.length > 0) {
        this.enforcing = true;
        Promise.resolve(this.onLimitExceeded(snapshot))
          .catch(() => {})
          .finally(() => {
            this.enforcing = false;
          });
      }
    }

    return snapshot;
  }

  async canInfer({ forceSample = false } = {}) {
    const snapshot = await this.sample({ force: forceSample });
    if (snapshot.status === "blocked") {
      return {
        allowed: false,
        status: snapshot.status,
        reason:
          snapshot.systemPressure?.level === "critical"
            ? "macOS system memory pressure is critical. Wait for memory to clear before starting new AI inference."
            : "Estimated workload memory reached the 6.4 GB hard limit. Unload models or close heavy workloads before retrying.",
        snapshot,
      };
    }
    return { allowed: true, status: snapshot.status, reason: "", snapshot };
  }

  async canLoadModel(estimatedDiskBytes = 0) {
    const snapshot = await this.sample({ force: true });
    if (snapshot.status === "blocked") {
      return {
        allowed: false,
        warning: false,
        projectedBytes: snapshot.estimatedCombinedBytes,
        reason:
          "Cannot load a model while workload memory is at the 6.4 GB limit or critical system pressure.",
        snapshot,
      };
    }
    const modelBudgetBytes = Math.round(
      Math.max(0, estimatedDiskBytes) * PRELOAD_OVERHEAD_MULTIPLIER,
    );
    // Any previously loaded model is unloaded first, so project Electron + new model headroom.
    const projectedBytes = snapshot.electronBytes + modelBudgetBytes;
    if (projectedBytes >= this.hardLimitBytes) {
      return {
        allowed: false,
        warning: true,
        projectedBytes,
        reason: `Loading this model is estimated at ${(projectedBytes / GB_BYTES).toFixed(2)} GB combined (including runtime overhead), exceeding the 6.4 GB hard limit.`,
        snapshot,
      };
    }
    return {
      allowed: true,
      warning:
        projectedBytes >= this.warnThresholdBytes ||
        snapshot.status === "warning",
      projectedBytes,
      reason: "",
      snapshot,
    };
  }
}

module.exports = {
  MemoryBudgetManager,
  GB_BYTES,
  WARN_THRESHOLD_BYTES,
  HARD_LIMIT_BYTES,
  RECOVERY_CEILING_BYTES,
  parseFootprintOutput,
};
