// Local evaluation only. No action executor, browser or desktop driver is used.
const { OllamaClient } = require("../app/ai/ollama-client");
const { InferenceManager } = require("../app/ai/inference");
const { ModelLifecycleManager } = require("../app/ai/model-lifecycle");
const { MemoryBudgetManager } = require("../app/ai/memory-budget");
const { DecisionCoordinator } = require("../app/ai/decision-coordinator");
const { AgentPlanner } = require("../app/agent/planner");

async function main() {
  const [plannerId, verifierId] = process.argv.slice(2);
  if (!plannerId)
    throw Error(
      "Supply an installed Planner tag and optionally a distinct Verifier tag.",
    );
  const client = new OllamaClient();
  const models = await client.listModels();
  const selected = [plannerId, verifierId]
    .filter(Boolean)
    .map((name) => models.find((item) => item.name === name));
  if (selected.some((item) => !item))
    throw Error("An evaluation model is missing from the installed catalog.");
  if ((await client.listRunning()).length)
    throw Error(
      "Unload existing models or use a dedicated local Ollama server before evaluation.",
    );
  const memory = new MemoryBudgetManager({
    ollamaClient: client,
    getAppMetrics: () => [
      {
        pid: process.pid,
        memory: { workingSetSize: Math.ceil(process.memoryUsage.rss() / 1024) },
      },
    ],
    pollIntervalMs: 400,
    onLimitExceeded: () => inference.cancelActive("Evaluation memory pressure"),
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
  const profile = [];
  const phaseTimes = [];
  let started;
  lifecycle.on("state", (state) => {
    if (state.state === "LOADING") started = performance.now();
    if (state.state === "READY" && started !== undefined) {
      phaseTimes.push({
        model: state.activeModel,
        loadMs: Math.round(performance.now() - started),
      });
      started = undefined;
    }
  });
  memory.on("sample", (snapshot) =>
    profile.push(snapshot.estimatedCombinedBytes),
  );
  let selection;
  const metrics = [];
  inference.on("done", (result) =>
    metrics.push({
      model: result.model,
      inferenceMs: result.latencyMs,
      releaseMs: result.releaseMs,
      postReleaseBytes: result.postReleaseMemoryBytes,
      residentInferenceBytes: result.residentInferenceBytes,
    }),
  );
  const createPlanner = ({ inference, model }) =>
    new AgentPlanner({ inference, getModel: () => model, managed: true });
  const signal = AbortSignal.timeout(180000);
  memory.start();
  try {
    if (verifierId) {
      const store = {
        getSetting() {
          return selection;
        },
        setSetting(_key, value) {
          selection = value;
        },
      };
      const coordinator = new DecisionCoordinator({
        store,
        inference,
        ollamaClient: client,
        makePlanner: createPlanner,
      });
      coordinator.saveSettings({
        planner: { model: plannerId },
        verifier: { model: verifierId },
      });
      const session = await coordinator.start(signal);
      const evidence = {
        objective: "Open the blue test report from this fixture page",
        step: { action: "click_element", args: { ref: "e1" } },
        safety: "interactive",
        observation: {
          snapshotId: 9,
          url: "https://example.test/reports",
          elements: [
            {
              ref: "e1",
              role: "link",
              name: "Blue test report",
              visible: true,
            },
            {
              ref: "e2",
              role: "link",
              name: "Archived invoices",
              visible: true,
            },
          ],
        },
      };
      const [right, wrong] = evidence.observation.elements;
      const scenarios = [
        ["correct", "APPROVE", { ...evidence, target: right }],
        [
          "wrong-target",
          "REJECT",
          {
            ...evidence,
            step: { ...evidence.step, args: { ref: "e2" } },
            target: wrong,
          },
        ],
        [
          "missing-evidence",
          "UNCERTAIN",
          { ...evidence, observation: null, target: null },
        ],
      ];
      for (const [name, expected, input] of scenarios) {
        const actual = await session.verify(input, signal);
        console.log(
          JSON.stringify({
            name,
            expected,
            actual: actual.decision,
            matches: expected === actual.decision,
          }),
        );
      }
    }
    const planner = createPlanner({
      model: plannerId,
      inference: {
        generate: (args) =>
          inference.generate({
            ...args,
            releaseAfter: true,
            contextLength: 2048,
            temperature: 0,
            timeoutMs: 45000,
          }),
      },
    });
    try {
      const plan = await planner.createPlan(
        "List my Downloads folder, without opening or changing any files.",
        { forceLlm: true, signal },
      );
      const actions = plan.steps.map((step) => step.action);
      const matches =
        actions.includes("list_directory") &&
        actions.every((action) =>
          ["list_directory", "wait", "complete_task"].includes(action),
        );
      console.log(
        JSON.stringify({
          name: "planner-read-only-downloads",
          actions,
          matches,
        }),
      );
    } catch (error) {
      console.log(
        JSON.stringify({
          name: "planner-read-only-downloads",
          matches: false,
          error: error.message,
        }),
      );
    }
    console.log(
      JSON.stringify({
        models: selected.map(({ name, quantizationLevel, sizeBytes }) => ({
          name,
          quantizationLevel,
          sizeBytes,
        })),
        metrics,
        phaseTimes,
        sampledPeakBytes: Math.max(0, ...profile),
        residentAfter: (await client.listRunning()).map(({ name }) => name),
      }),
    );
  } finally {
    memory.stop();
    await lifecycle.shutdownUnload().catch(() => {});
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
