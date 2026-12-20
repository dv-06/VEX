const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MemoryBudgetManager,
  GB_BYTES,
  parseFootprintOutput,
} = require("../app/ai/memory-budget");

test("parseFootprintOutput parses KB, MB, and GB macOS footprint lines", () => {
  const sample = `
Auxiliary data:
    phys_footprint: 1600 KB
`;
  assert.equal(parseFootprintOutput(sample), 1600 * 1024);
  assert.equal(
    parseFootprintOutput("phys_footprint: 1.5 GB"),
    Math.round(1.5 * 1024 ** 3),
  );
  assert.equal(parseFootprintOutput("no match"), null);
});

test("MemoryBudgetManager avoids double-counting Ollama process memory and /api/ps residency", async () => {
  const manager = new MemoryBudgetManager({
    getAppMetrics: () => [{ pid: 100, memory: { workingSetSize: 900 * 1024 } }],
    footprintProbe: async (pids) => {
      if (pids.includes(100))
        return { bytes: 0.5 * GB_BYTES, method: "footprint" };
      if (pids.includes(200))
        return { bytes: 2.0 * GB_BYTES, method: "footprint" };
      return null;
    },
    ollamaPidsProbe: async () => [200],
    ollamaClient: {
      async listRunning() {
        return [
          {
            name: "qwen3-vl:2b-instruct",
            sizeBytes: 2.1 * GB_BYTES,
            sizeVramBytes: 2.0 * GB_BYTES,
          },
        ];
      },
    },
    pressureProbe: async () => ({
      freePct: 68,
      level: "normal",
      source: "memory_pressure",
    }),
  });

  const snap = await manager.sample({ force: true });
  assert.equal(snap.isEstimate, true);
  assert.equal(snap.status, "normal");
  // max(2.0 GB, 2.1 GB) = 2.1 GB, plus 0.5 GB Electron = 2.6 GB (never 4.6 GB)
  assert.equal(snap.ollamaAttributedBytes, 2.1 * GB_BYTES);
  assert.equal(snap.estimatedCombinedBytes, 2.6 * GB_BYTES);
});

test("MemoryBudgetManager emits 5.5 GB warning, enforces 6.4 GB hard block + recovery, and escalates OS pressure", async () => {
  let simModelBytes = 4.9 * GB_BYTES;
  let simElectronBytes = 0.7 * GB_BYTES;
  let simPressure = { freePct: 50, level: "normal", source: "memory_pressure" };
  let active = [{ name: "heavy-model", sizeBytes: simModelBytes }];
  let triggeredLimitCallback = 0;

  const events = [];
  const manager = new MemoryBudgetManager({
    getAppMetrics: () => [{ pid: 100, memory: { workingSetSize: 700 * 1024 } }],
    footprintProbe: async () => ({
      bytes: simElectronBytes,
      method: "footprint",
    }),
    ollamaPidsProbe: async () => [],
    ollamaClient: {
      async listRunning() {
        return active.map((m) => ({ ...m, sizeBytes: simModelBytes }));
      },
    },
    pressureProbe: async () => simPressure,
    onLimitExceeded: async () => {
      triggeredLimitCallback++;
      active = [];
      simModelBytes = 0;
    },
  });

  manager.on("warning", () => events.push("warning"));
  manager.on("blocked", () => events.push("blocked"));
  manager.on("recovered", () => events.push("recovered"));

  // 0.7 + 4.9 = 5.6 GB -> Warning (>= 5.5 GB)
  const warnCheck = await manager.canInfer({ forceSample: true });
  assert.equal(warnCheck.allowed, true);
  assert.equal(warnCheck.status, "warning");
  assert.ok(events.includes("warning"));

  // Cross 6.4 GB -> Blocked + triggers unload callback
  simModelBytes = 5.9 * GB_BYTES;
  const blockCheck = await manager.canInfer({ forceSample: true });
  assert.equal(blockCheck.allowed, false);
  assert.equal(blockCheck.status, "blocked");
  assert.equal(triggeredLimitCallback, 1);

  // Hysteresis check: still blocked while above 6.0 GB even if unloaded externally
  simElectronBytes = 6.1 * GB_BYTES;
  const sticky = await manager.canInfer({ forceSample: true });
  assert.equal(sticky.allowed, false);

  // Drops cleanly below 6.0 GB -> Recovers
  simElectronBytes = 0.6 * GB_BYTES;
  const recovered = await manager.canInfer({ forceSample: true });
  assert.equal(recovered.allowed, true);
  assert.equal(recovered.status, "normal");
  assert.ok(events.includes("recovered"));

  // Critical macOS memory pressure blocks even with low process bytes
  simPressure = { freePct: 5, level: "critical", source: "memory_pressure" };
  const pressBlock = await manager.canInfer({ forceSample: true });
  assert.equal(pressBlock.allowed, false);
  assert.match(pressBlock.reason, /pressure is critical/i);
});

test("MemoryBudgetManager falls back safely when footprint tool is unavailable", async () => {
  const manager = new MemoryBudgetManager({
    getAppMetrics: () => [{ pid: 100, memory: { workingSetSize: 600 * 1024 } }],
    footprintProbe: async () => null,
    ollamaPidsProbe: async () => [200],
    psRssProbe: async () => 500 * 1024 * 1024,
    ollamaClient: {
      async listRunning() {
        return [];
      },
    },
    pressureProbe: async () => ({
      freePct: 70,
      level: "normal",
      source: "os_freemem",
    }),
  });

  const snap = await manager.sample({ force: true });
  assert.equal(snap.electronMethod, "working_set_upper_bound");
  assert.equal(snap.ollamaMethod, "rss_upper_bound");
  assert.equal(snap.electronBytes, 600 * 1024 * 1024);
});
