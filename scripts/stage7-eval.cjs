const { evaluate } = require("../app/ai/evidence-evaluation");
const { OllamaClient } = require("../app/ai/ollama-client");
const { InferenceManager } = require("../app/ai/inference");
const { ModelLifecycleManager } = require("../app/ai/model-lifecycle");
const { MemoryBudgetManager } = require("../app/ai/memory-budget");

async function main() {
  const client = new OllamaClient();
  if ((await client.listRunning()).length)
    throw Error("Use an idle evaluation server");
  const catalog = await client.listModels();
  const memory = new MemoryBudgetManager({
    ollamaClient: client,
    getAppMetrics: () => [
      {
        pid: process.pid,
        memory: { workingSetSize: process.memoryUsage.rss() / 1024 },
      },
    ],
    onLimitExceeded: () => inference.cancelActive("memory budget"),
  });
  const lifecycle = new ModelLifecycleManager({
    ollamaClient: client,
    memoryBudget: memory,
  });
  const inference = new InferenceManager({
    ollamaClient: client,
    lifecycle,
    memoryBudget: memory,
  });
  let phases = [],
    peak = 0;
  memory.on("sample", (s) => {
    peak = Math.max(peak, s.estimatedCombinedBytes);
  });
  inference.on(
    "done",
    ({ model, latencyMs, releaseMs, postReleaseMemoryBytes }) =>
      phases.push({ model, latencyMs, releaseMs, postReleaseMemoryBytes }),
  );
  const catalogNames = catalog.map((item) => item.name);
  const names = process.argv.slice(2);
  if (names.length < 2 || names.some((name) => !catalogNames.includes(name)))
    throw Error("Provide distinct installed tags");
  memory.start();
  try {
    for (const [index, planner] of names.entries()) {
      const verifier = names[(index + 1) % names.length];
      const digest = (name) =>
        catalog.find((item) => item.name === name).digest;
      if (planner === verifier || digest(planner) === digest(verifier))
        throw Error("Model identities must differ");
      for (
        let iteration = 1;
        iteration <= Number(process.env.VEX_STAGE7_REPS || 3);
        iteration++
      ) {
        const url = "https://fixture.test/reports";
        const observed = {
          id: "obs-1",
          generation: 1,
          window: "tab-1",
          frame: "main",
          document: "doc-1",
          backend: "browser",
          platform: process.platform,
          origin: new URL(url).origin,
          url,
          complete: true,
          capturedAt: Date.now(),
          targets: ["Annual Report", "Quarterly Report"].map((name, i) => ({
            id: "e" + (i + 1),
            name,
            role: "link",
            document: "doc-1",
            frame: "main",
            observationId: "obs-1",
            generation: 1,
            actionable: true,
            visible: true,
            enabled: true,
          })),
        };
        const fixture = {
          objective: "Open Annual Report, then verify Annual Report Details.",
          authorizedCandidate: "annual",
          requirement: { id: "details", expected: "Annual Report Details" },
          candidates: ["annual", "quarterly"].map((id, i) => ({
            id,
            step: { action: "click_element", args: { ref: "e" + (i + 1) } },
          })),
        };
        phases = [];
        peak = 0;
        const run = (model) => (options) =>
          inference.generate({
            ...options,
            model,
            contextLength: 2048,
            temperature: 0,
            timeoutMs: 25000,
            releaseAfter: true,
          });
        const result = await evaluate({
          fixture,
          read: async () => observed,
          runPlanner: run(planner),
          runVerifier: run(verifier),
          confirmReleased: async () => !(await client.listRunning()).length,
        });
        console.log(
          JSON.stringify({
            planner,
            verifier,
            plannerDigest: digest(planner),
            verifierDigest: digest(verifier),
            iteration,
            peak,
            phases,
            ...result,
          }),
        );
      }
    }
  } finally {
    memory.stop();
    await lifecycle.shutdownUnload();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
