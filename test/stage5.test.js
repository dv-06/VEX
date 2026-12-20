const { test } = require("node:test");
const assert = require("node:assert/strict");
const { AgentController } = require("../app/agent/agent");
const { InferenceManager } = require("../app/ai/inference");
const { ModelLifecycleManager } = require("../app/ai/model-lifecycle");
const {
  DecisionCoordinator,
  verifierEvidence,
} = require("../app/ai/decision-coordinator");
const { VexStore } = require("../app/ai/store");

const models = [
  { name: "planner:local", digest: "one", sizeBytes: 10 },
  { name: "critic:local", digest: "two", sizeBytes: 10 },
];
const step = {
  action: "open_application",
  args: { app: "Calculator" },
  description: "Open Calculator",
};
function reviewResponse(decision, extra) {
  return JSON.stringify({
    contract_version: "1.0",
    decision,
    evidence_ids: ["ev_01", "ev_02", "ev_03"],
    reason_code:
      decision === "APPROVE"
        ? "aligned"
        : decision === "REJECT"
          ? "conflict"
          : "incomplete",
    ...extra,
  });
}

function fixture(t, settings = {}) {
  const events = [];
  const running = new Set();
  let active = false;
  const memoryBudget = {
    async canInfer() {
      return { allowed: !settings.pressure?.(), reason: "memory hard limit" };
    },
    async canLoadModel() {
      return { allowed: true };
    },
    getLatest() {
      return {};
    },
    async sample() {
      return { estimatedCombinedBytes: 500 };
    },
  };
  const client = {
    async getStatus() {
      return { running: true };
    },
    async getModelDetails() {
      return { supportsVision: false };
    },
    async listModels() {
      return settings.installed || models;
    },
    async listRunning() {
      return [...running].map((name) => ({ name }));
    },
    async loadModel(name, options) {
      assert.equal(running.size, 0);
      events.push("load:" + name);
      assert.equal(options.numCtx, 2048);
      if (settings.failLoad === name) throw Error("load crash");
      running.add(name);
    },
    async unloadModel(name) {
      events.push("unload:" + name);
      if (settings.failUnload !== name) running.delete(name);
    },
    async chatStream({ model, messages, options, format }, _, signal) {
      assert.equal(active, false);
      assert.deepEqual([...running], [model]);
      assert.equal(options.temperature, 0);
      active = true;
      events.push("infer:" + model);
      try {
        if (model === "planner:local")
          return {
            text: JSON.stringify({ steps: [step] }),
            done: true,
            doneReason: "stop",
          };
        assert.ok(format.properties.decision.enum.includes("REJECT"));
        const evidence = JSON.parse(messages.at(-1).content);
        assert.equal(evidence.objective, "Open Calculator");
        assert.equal(evidence.proposal.arguments.app, "Calculator");
        if (settings.crash) throw Error("model crash");
        if (settings.waitForAbort)
          await new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        return {
          text: settings.response ?? reviewResponse("APPROVE"),
          done: !settings.truncated,
          doneReason: settings.truncated ? "length" : "stop",
        };
      } finally {
        active = false;
      }
    },
  };
  const lifecycle = new ModelLifecycleManager({
    ollamaClient: client,
    memoryBudget,
    unloadVerifyAttempts: 1,
    unloadVerifyIntervalMs: 1,
  });
  const inference = new InferenceManager({
    ollamaClient: client,
    lifecycle,
    memoryBudget,
  });
  const store = new VexStore(":memory:");
  t.after(() => store.close());
  const coordinator = new DecisionCoordinator({
    store,
    inference,
    ollamaClient: client,
    makePlanner: ({ inference, model }) => ({
      async createPlan(goal, { signal }) {
        const result = await inference.generate({
          model,
          prompt: goal,
          signal,
        });
        settings.afterPlan?.();
        return JSON.parse(result.text);
      },
    }),
  });
  coordinator.saveSettings({
    planner: { model: models[0].name },
    verifier: { model: models[1].name, timeoutMs: settings.timeoutMs },
  });
  const controller = new AgentController({
    store,
    decisionCoordinator: coordinator,
    planner: { createPlan: async () => assert.fail("legacy fallback") },
    executor: {
      async observe() {
        return { frontmostApp: "Fixture", axControls: [] };
      },
      async executeStep() {
        events.push("dispatch");
        return {};
      },
    },
    verifier:
      (settings.veto && {
        async verify() {
          events.push("policy");
          return { decision: "REJECT" };
        },
      }) ||
      undefined,
    maxExecutionMs: settings.maxExecutionMs || 5000,
  });
  return { coordinator, controller, events, inference, running, store };
}

test("Stage 5 Planner and Verifier run sequentially and persist a minimal decision record", async (t) => {
  const f = fixture(t);
  const result = await f.controller.runTask("Open Calculator");
  assert.deepEqual(f.events, [
    "load:planner:local",
    "infer:planner:local",
    "unload:planner:local",
    "load:critic:local",
    "infer:critic:local",
    "unload:critic:local",
    "dispatch",
  ]);
  assert.equal(f.running.size, 0);
  assert.equal(result.status, "PARTIALLY_COMPLETED");
  const record = f.controller.journal
    .read()
    .find((row) => row.action === step.action);
  assert.equal(record.aiDecision, "APPROVE");
  assert.equal(record.verifierDecision, "APPROVE");
  assert.equal(record.verifierModel, "critic:local");
  assert.equal(record.args, undefined);
});

test("Stage 5 fails closed on rejection, uncertainty, malformed output and deterministic veto", async (t) => {
  for (let round = 0; round < 30; round++) {
    for (const [response, veto] of [
      [reviewResponse("REJECT"), false],
      [reviewResponse("UNCERTAIN"), false],
      ["APPROVE", false],
      [reviewResponse("APPROVE", { extra: 1 }), false],
      [reviewResponse("APPROVE"), true],
    ]) {
      const f = fixture(t, { response, veto });
      await assert.rejects(f.controller.runTask("Open Calculator"), /verifier/);
      assert.equal(f.events.includes("dispatch"), false);
      assert.equal(f.events.includes("policy"), veto);
      assert.equal(f.running.size, 0);
    }
  }
});

test("Stage 5 does not substitute for absent models, aliases, load/unload failures or canceled planning", async (t) => {
  for (const [options, error] of [
    [{ installed: [models[0]] }, /verifier model is not installed/i],
    [{ installed: [models[1]] }, /planner model is not installed/i],
    [
      { installed: [models[0], { ...models[1], digest: "one" }] },
      /same model/i,
    ],
    [{ failLoad: "planner:local" }, /load crash/],
    [{ failUnload: "planner:local" }, /release could not be confirmed/],
    [{ failLoad: "critic:local" }, /AI verifier uncertain/],
    [{ failUnload: "critic:local" }, /release was unconfirmed/],
    [{ crash: true }, /AI verifier uncertain/],
    [{ truncated: true }, /AI verifier uncertain/],
    [{ pressure: () => true }, /memory hard limit/],
  ]) {
    const f = fixture(t, options);
    await assert.rejects(f.controller.runTask("Open Calculator"), error);
    assert.equal(f.events.includes("dispatch"), false);
    if (options.failUnload === "planner:local")
      assert.equal(f.events.includes("load:critic:local"), false);
  }
  let f;
  f = fixture(t, { afterPlan: () => f.controller.stop() });
  assert.equal(
    (await f.controller.runTask("Open Calculator")).status,
    "STOPPED",
  );
  assert.equal(f.events.includes("load:critic:local"), false);
  assert.equal(f.running.size, 0);
});

test("Stage 5 verifier timeout releases the model without dispatch", async (t) => {
  const f = fixture(t, { waitForAbort: true, timeoutMs: 1000 });
  const keepAlive = setInterval(() => {}, 100);
  try {
    await assert.rejects(
      f.controller.runTask("Open Calculator"),
      /AI verifier uncertain/,
    );
  } finally {
    clearInterval(keepAlive);
  }
  assert.equal(f.events.includes("dispatch"), false);
  assert.equal(f.running.size, 0);
  assert.equal(f.inference.isBusy(), false);
});

test("Stage 5 verifier evidence includes observed scope and excludes previous arguments, values and screenshots", () => {
  const value = verifierEvidence({
    objective: "Find the report",
    step: { action: "click_element", args: { ref: "e1" } },
    observation: {
      snapshotId: 7,
      screen: "private pixels",
      elements: [{ ref: "e1", name: "Report", value: "secret" }],
    },
    target: { ref: "e1", name: "Report" },
    history: [{ action: "type_text", args: { text: "private message" } }],
    safety: "interactive",
  });
  assert.equal(value.observation.id, 7);
  assert.equal(value.target.name, "Report");
  assert.doesNotMatch(JSON.stringify(value), /private|secret/);
});

test("Stage 5 bounded replanning reviews a new target and does not dispatch rejected proposals", async () => {
  const url = "https://example.test/reports";
  const proposals = [];
  let decisions = 0;
  let dispatches = 0;
  let reads = 0;
  const select = (ref) => ({
    action: "click_element",
    args: { ref },
    description: "Open report",
  });
  const controller = new AgentController({
    planner: {},
    decisionCoordinator: {
      async start() {
        return {
          planner: {
            async createPlan() {
              return {
                mode: "adaptive",
                goal: "Open report",
                initialUrl: url,
                milestones: [
                  { id: "page_loaded", required: true },
                  { id: "details_opened", required: true },
                ],
                searchTarget: "report",
              };
            },
            async decideNextAction({ history }) {
              if (decisions > 0) assert.match(history.at(-1).error, /rejected/);
              return { done: false, step: select(decisions++ ? "e2" : "e1") };
            },
          },
          async verify({ step }) {
            proposals.push(step.args.ref);
            return { decision: "REJECT" };
          },
        };
      },
    },
    executor: {
      async observe(ctx) {
        const observation = {
          snapshotId: ++reads,
          url,
          title: "Report listing",
          visibleText: "This page contains documents to inspect.",
          elements: [
            { ref: "e1", name: "First", visible: true },
            { ref: "e2", name: "Second", visible: true },
          ],
        };
        ctx.lastObservation = observation;
        return observation;
      },
      async executeStep() {
        dispatches++;
      },
    },
  });
  const result = await controller.runTask("Open report");
  assert.equal(result.status, "BLOCKED");
  assert.deepEqual(proposals, ["e1", "e2"]);
  assert.equal(dispatches, 0);
  assert.equal(
    controller.journal.read().filter((entry) => entry.aiDecision === "REJECT")
      .length,
    2,
  );
});

test("Stage 5 fixed plan revises arguments once while preserving the safety tier", async () => {
  const proposals = [];
  const controller = new AgentController({
    planner: {},
    decisionCoordinator: {
      async start() {
        return {
          planner: {
            async createPlan() {
              return {
                steps: [
                  { ...step, args: { app: "Wrong app" }, risk: "sensitive" },
                ],
              };
            },
            async reviseStep() {
              return step;
            },
          },
          async verify({ step, safety }) {
            assert.equal(safety, "sensitive");
            proposals.push(step.args.app);
            return { decision: proposals.length === 1 ? "REJECT" : "APPROVE" };
          },
        };
      },
    },
    executor: {
      async observe() {
        return { frontmostApp: "Fixture" };
      },
      async executeStep() {
        assert.fail("model approval cannot authorize sensitive input");
      },
    },
  });
  await assert.rejects(
    controller.runTask("Open Calculator"),
    /user approval required/,
  );
  assert.deepEqual(proposals, ["Wrong app", "Calculator"]);
  assert.equal(controller.journal.read().length, 2);
  assert.ok(
    controller.journal
      .read()
      .every(({ dispatchState }) => dispatchState === "not_dispatched"),
  );
});
