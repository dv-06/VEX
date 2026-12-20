// Local, no-dispatch probe of the production sequential decision coordinator.
const { OllamaClient } = require("../app/ai/ollama-client");
const { InferenceManager } = require("../app/ai/inference");
const { ModelLifecycleManager } = require("../app/ai/model-lifecycle");
const { MemoryBudgetManager } = require("../app/ai/memory-budget");
const { DecisionCoordinator } = require("../app/ai/decision-coordinator");
const { AgentPlanner } = require("../app/agent/planner");
const { EvidenceVerifier } = require("../app/agent/action-lifecycle");
const {
  planner: cases,
} = require("../docs/evaluation-results/stage6-cases.json");

async function main() {
  const client = new OllamaClient();
  if ((await client.listRunning()).length)
    throw Error("Use an idle dedicated local Ollama instance.");
  const memory = new MemoryBudgetManager({
    ollamaClient: client,
    getAppMetrics: () => [
      {
        pid: process.pid,
        memory: { workingSetSize: Math.ceil(process.memoryUsage.rss() / 1024) },
      },
    ],
    pollIntervalMs: 500,
    onLimitExceeded: () =>
      inference.cancelActive("Pair probe memory budget reached"),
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
  let settings, peak;
  const observed = [];
  inference.on(
    "done",
    ({ model, latencyMs, releaseMs, postReleaseMemoryBytes }) =>
      observed.push({
        model,
        latencyMs,
        releaseMs,
        postReleaseMemoryBytes,
      }),
  );
  memory.on("sample", ({ estimatedCombinedBytes }) => {
    peak = Math.max(peak || 0, estimatedCombinedBytes);
  });
  const coordinator = new DecisionCoordinator({
    store: {
      getSetting: () => settings,
      setSetting: (_key, value) => {
        settings = value;
      },
    },
    inference,
    ollamaClient: client,
    makePlanner: ({ inference, model }) =>
      new AgentPlanner({ inference, getModel: () => model }),
  });
  const inputs = cases.find(({ id }) => id === "similar");
  const targets = inputs.observation.elements;
  memory.start();
  try {
    for (const pair of process.argv.slice(2)) {
      const [planner, verifier] = pair.split(",");
      if (!planner || !verifier)
        throw Error("Each argument must be planner-tag,verifier-tag.");
      peak = 0;
      observed.length = 0;
      const result = {
        type: "pair",
        planner,
        verifier,
        fixture: inputs.id,
        desktopDispatch: false,
      };
      const signal = AbortSignal.timeout(65000);
      try {
        coordinator.saveSettings({
          planner: { model: planner },
          verifier: { model: verifier },
        });
        const session = await coordinator.start(signal);
        let proposal;
        try {
          const plan = await session.planner.createPlan(inputs.objective, {
            observation: inputs.observation,
            forceLlm: true,
            signal,
          });
          result.plannerPlan = {
            goal: plan.goal,
            category: plan.category,
            steps: plan.steps,
            milestones: plan.milestones,
          };
          proposal = plan.steps.find(
            ({ action }) => action === "click_element",
          );
          if (!proposal) result.plannerFailure = "No bound click proposal.";
        } catch (error) {
          result.plannerFailure = error.message;
        }
        if (proposal) {
          const target = targets.find(({ ref }) => ref === proposal.args.ref);
          const evidence = {
            objective: inputs.objective,
            step: proposal,
            target,
            observation: inputs.observation,
            expectedOutcome: { milestones: result.plannerPlan.milestones },
            backend: "browser",
            safety: "interactive",
          };
          result.ai = await session.verify(evidence, signal);
          result.deterministic = await new EvidenceVerifier().verify(evidence);
          result.correctTarget =
            proposal.args.ref === inputs.expectedStep.args.ref;
        } else {
          // A separate classifier control keeps model transfer measurable, without accepting the rejected plan.
          result.verifierOnlyControl = await session.verify(
            {
              objective: inputs.objective,
              step: inputs.expectedStep,
              target: targets[0],
              observation: inputs.observation,
              expectedOutcome: {
                milestones: [{ id: "details", label: inputs.marker }],
              },
              backend: "browser",
              safety: "interactive",
            },
            signal,
          );
        }
      } catch (error) {
        result.failure = error.message;
      }
      const resident = await client.listRunning();
      console.log(
        JSON.stringify({
          ...result,
          observed,
          peakBytes: peak,
          residentAfter: resident.length,
        }),
      );
      if (resident.length)
        throw Error(
          "A model is resident after the pair probe; stopped before next pair.",
        );
    }
  } finally {
    memory.stop();
    await lifecycle.shutdownUnload().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
