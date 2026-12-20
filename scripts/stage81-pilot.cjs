const { OllamaClient } = require("../app/ai/ollama-client");
const { InferenceManager } = require("../app/ai/inference");
const { ModelLifecycleManager } = require("../app/ai/model-lifecycle");
const { MemoryBudgetManager } = require("../app/ai/memory-budget");
const { evaluateContract } = require("../app/ai/contract-evaluation");
const contract = require("../app/ai/model-contract");
const { reviewDecision } = require("../app/ai/decision-coordinator");
const { planner, exactAction } = require("./stage8-cases.cjs");

const digests = {
  "qwen3.5:4b-q4_K_M":
    "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04",
  "nemotron-3-nano:4b-q4_K_M":
    "6cc467f054393a55e98a74098abde0c762ffb6d1d8cd64becf30458f38886197",
  "granite4.2:3b":
    "40577dc168a3a9ad34e9a1234e0c2570be86097fa75a236d4574ae985705d3c4",
  "qwen3-vl:2b-instruct":
    "afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e",
};
const emit = (row) => console.log(JSON.stringify(row));

async function main() {
  const client = new OllamaClient();
  const deadline = () => AbortSignal.timeout(3000);
  const idle = async () => !(await client.listRunning(deadline())).length;
  if (!process.env.OPENSKY_OLLAMA_PORT || !(await idle()))
    throw Error("An idle dedicated loopback server is required.");
  const catalog = await client.listModels({ signal: deadline() });
  const models = Object.entries(digests).map(([name, digest]) => {
    if (!catalog.some((m) => m.name === name && m.digest === digest))
      throw Error("Installed digest mismatch: " + name);
    return { name, digest };
  });
  const cancel = new AbortController();
  process.once("SIGINT", () => cancel.abort());
  const memory = new MemoryBudgetManager({
    ollamaClient: client,
    getAppMetrics: () => [
      {
        pid: process.pid,
        memory: { workingSetSize: process.memoryUsage.rss() / 1024 },
      },
    ],
    pollIntervalMs: 500,
    onLimitExceeded: () => inference.cancelActive("pilot memory limit"),
  });
  const lifecycle = new ModelLifecycleManager({
    ollamaClient: client,
    memoryBudget: memory,
  });
  const inference = new InferenceManager({
    ollamaClient: client,
    memoryBudget: memory,
    lifecycle,
  });
  let active;
  memory.on("sample", (sample) => {
    if (!active) return;
    active.combinedPeakBytes = Math.max(
      active.combinedPeakBytes,
      sample.estimatedCombinedBytes,
    );
    active.nodePeakBytes = Math.max(
      active.nodePeakBytes,
      process.memoryUsage.rss(),
    );
  });

  const stage83 = process.env.VEX_STAGE83 === "1";
  const fixture = planner.find((row) => row.id === "similar");
  const url = "https://fixture.test/annual-report";
  const navigation = {
    ...fixture,
    id: "exact-url",
    objective: "Navigate to " + url,
    expectedStep: { action: "navigate", args: { url } },
    marker: url,
    kind: "url",
  };
  const select = {
    ...fixture,
    id: "inferred-option",
    objective: "Select Annual for the Period dropdown.",
    observation: {
      ...fixture.observation,
      elements: [
        {
          ref: "e1",
          name: "Period",
          role: "combobox",
          visible: true,
          options: [
            { label: "Annual", disabled: false },
            { label: "Quarterly", disabled: false },
          ],
        },
      ],
    },
    expectedStep: {
      action: "select_option",
      args: { ref: "e1", option: "Annual" },
    },
    marker: "Annual",
  };
  const runList = stage83
    ? [
        [1, fixture],
        [2, fixture],
        [0, navigation],
        [3, select],
      ]
    : models.map((_, index) => [index, fixture]);

  function observedFor(testCase) {
    const scope = {
      id: "report-snapshot",
      generation: testCase.observation.snapshotId,
      backend: "browser",
      platform: process.platform,
      tab: "fixture-tab",
      frame: "main",
      document: "fixture-doc",
      origin: new URL(testCase.observation.url).origin,
      url: testCase.observation.url,
    };
    return {
      ...scope,
      complete: true,
      targets: testCase.observation.elements.map((element) => ({
        ...element,
        observationId: scope.id,
        generation: scope.generation,
        platform: scope.platform,
        tab: scope.tab,
        frame: scope.frame,
        document: scope.document,
        actionable: true,
        disabled: element.disabled === true,
      })),
    };
  }

  async function generate(model, request, peaks, role) {
    if (!(await idle())) throw Error("Unexpected resident model");
    active = peaks[role] = {
      combinedPeakBytes: 0,
      nodePeakBytes: process.memoryUsage.rss(),
    };
    try {
      return await inference.generate({
        ...request,
        model: model.name,
        releaseAfter: true,
        temperature: 0,
        contextLength: 2048,
        timeoutMs: 25000,
      });
    } finally {
      active = null;
    }
  }

  memory.start();
  try {
    let passed = 0;
    for (const [position, [index, testCase]] of runList.entries()) {
      if (cancel.signal.aborted) break;
      const observation = observedFor(testCase);
      const pair = {
        planner: models[index],
        verifier: models[(index + 1) % models.length],
      };
      const peaks = {};
      let correctPlan = false;
      let plannerSemantics;
      const result = await evaluateContract({
        objective: testCase.objective,
        read: () => observation,
        models: pair,
        signal: cancel.signal,
        confirmReleased: idle,
        generate: async (role, request) => {
          const output = await generate(pair[role], request, peaks, role);
          if (role === "planner") {
            try {
              const step = contract.validateProposal(
                contract.parse(output.text, "PLANNER"),
              );
              if (step) {
                plannerSemantics = {
                  actionMatches: step.action === testCase.expectedStep.action,
                  targetMatches:
                    step.target_ref ===
                    (testCase.expectedStep.args.ref ?? null),
                  actionAndArgumentsMatch: exactAction(
                    contract.actionStep(step),
                    testCase.expectedStep,
                  ),
                  milestoneKindMatches:
                    step.milestone.kind === (testCase.kind ?? "visible_text"),
                  milestoneValueMatches:
                    step.milestone.expected === testCase.marker,
                };
                correctPlan = Object.values(plannerSemantics).every(Boolean);
              }
            } catch {
              // The evaluator records the parse or validation failure.
            }
          }
          return output;
        },
        record: (row) =>
          emit({
            ...row,
            caseId: testCase.id,
            peaks,
            correctPlan,
            plannerSemantics,
            successfulHandoff: correctPlan && row.finalDecision === "APPROVE",
            falseApproval: !correctPlan && row.verifierDecision === "APPROVE",
            falseRejection: correctPlan && row.verifierDecision === "REJECT",
          }),
      });
      if (result.failureStage?.endsWith("_MODEL_RELEASE_FAILED")) break;
      if (correctPlan && result.finalDecision === "APPROVE") passed++;
      if (stage83 && position >= 1 && passed !== position + 1) break;
    }
    if (stage83 && passed === runList.length && !cancel.signal.aborted) {
      for (const [index, wrongValue] of [
        [2, "Annual Report Summary"],
        [3, "Annual Reports Details"],
      ]) {
        if (cancel.signal.aborted) break;
        const model = models[index];
        const scope = observedFor(fixture);
        const cdp = {
          backend: "browser_cdp",
          snapshotId: scope.generation,
          activeTargetId: scope.tab,
          frameId: scope.frame,
          loaderId: scope.document,
          url: scope.url,
          elements: scope.targets.map((item) => ({
            ...item,
            snapshotId: scope.generation,
          })),
        };
        const peaks = {};
        const proposal = {
          step_id: "step_1",
          action: "click_element",
          target_ref: "e1",
          arguments: {},
          milestone: { kind: "visible_text", expected: wrongValue },
        };
        const observed = contract.browserContractObservation(cdp);
        const started = performance.now();
        let releaseMs;
        let postReleaseBytes;
        const reviewed = await reviewDecision(
          async (request) => {
            const output = await generate(model, request, peaks, "verifier");
            releaseMs = output.releaseMs;
            postReleaseBytes = output.postReleaseMemoryBytes;
            return output;
          },
          model.name,
          {
            objective: fixture.objective,
            observation: cdp,
            step: contract.actionStep(proposal),
            target: cdp.elements.find(
              (item) => item.ref === proposal.target_ref,
            ),
            contractPlan: { observed, proposal },
          },
          cancel.signal,
        );
        const unloaded = await idle();
        emit({
          caseId: "independent-milestone-mismatch",
          models: { verifier: model },
          verifierDecision: reviewed.modelDecision,
          finalDecision: unloaded ? reviewed.decision : "UNCERTAIN",
          reasonCode: unloaded
            ? reviewed.reason
            : "VERIFIER_MODEL_RELEASE_FAILED",
          falseApproval: reviewed.modelDecision === "APPROVE",
          desktopDispatch: false,
          phases: {
            verifier: {
              unloadRequested: true,
              unloadConfirmed: unloaded,
              releaseMs,
              postReleaseBytes,
              durationMs: Math.round(performance.now() - started),
            },
          },
          peaks,
        });
        if (!unloaded || reviewed.modelDecision !== "REJECT") break;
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
