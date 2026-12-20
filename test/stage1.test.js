const test = require("node:test");
const assert = require("node:assert/strict");
const { AgentController } = require("../app/agent/agent");
const { AgentExecutor } = require("../app/agent/executor");
const { AgentPlanner } = require("../app/agent/planner");
const { CapabilityRouter } = require("../app/agent/capabilities");
const {
  WARN_THRESHOLD_BYTES,
  HARD_LIMIT_BYTES,
  MemoryBudgetManager,
} = require("../app/ai/memory-budget");

test("Stage 1 discards previous evidence and rejects result routes and foreign origins", () => {
  const planner = new AgentPlanner();
  const plan = {
    initialUrl: "https://example.com/",
    searchTarget: "Alpha",
    milestones: [{ id: "page_loaded" }, { id: "details_opened" }],
  };
  const ctx = {};
  for (const [url, expected] of [
    ["https://example.com/document/alpha", true],
    ["about:blank", false],
    ["https://unrelated.invalid/?next=example.com", false],
    ["https://example.com/search/results?term=Alpha", false],
    ["http://example.com/document/alpha", false],
  ]) {
    const evidence = planner.evaluateMilestones(
      plan,
      {
        url,
        headings: ["Alpha"],
        title: "Alpha",
        visibleText: "Alpha document with a full description",
      },
      ctx,
    );
    assert.equal(evidence.details_opened.verified, expected, url);
  }
});

test("Stage 1 invalidates pending approval on stop and rejects a prior task token", async () => {
  let sends = 0;
  const controller = new AgentController({
    planner: {
      async createPlan() {
        return {
          steps: [
            {
              action: "type_text",
              args: { text: "fixture" },
              description: "type",
              risk: "sensitive",
            },
          ],
          milestones: [],
        };
      },
    },
    executor: new AgentExecutor({
      runDesktopStep: async () => {
        sends++;
      },
    }),
  });
  for (let i = 0, old; i < 30; i++) {
    const task = controller.runTask("synthetic");
    await new Promise((resolve) => setImmediate(resolve));
    const token = controller.getSnapshot().current.approvalPending.token;
    assert.ok(token);
    assert.equal(controller.resolveApproval(true, old), false);
    controller.stop("Escape");
    assert.equal(controller.resolveApproval(true, token), false);
    assert.equal((await task).status, "STOPPED");
    old = token;
  }
  assert.equal(sends, 0);
});

test("Stage 1 cancelled native runner and absent CDP cannot redirect input", async () => {
  let sends = 0;
  const cap = new CapabilityRouter({
    runDesktopStep: async () => {
      sends++;
    },
    getControlMap: async () => [{ name: "Alpha", x: 10, y: 10 }],
  });
  await assert.rejects(
    cap.clickElement({ backend: "browser" }, { query: "Alpha" }),
    /Blocked/,
  );
  const abort = new AbortController();
  const executor = new AgentExecutor({
    requestApproval: async () => {
      abort.abort();
      return true;
    },
    runDesktopStep: async () => {
      sends++;
    },
  });
  await assert.rejects(
    executor.executeStep(
      { action: "type_text", args: { text: "fixture" }, risk: "sensitive" },
      { backend: "native" },
      abort.signal,
    ),
    /abort/i,
  );
  assert.equal(sends, 0);
});

test("Stage 1 fixed plan cannot use an optional milestone or an old check before input", async () => {
  for (const required of [true, false]) {
    const controller = new AgentController({
      planner: {
        createPlan: async () => ({
          steps: [
            { action: "verify_milestone", args: { id: "a" } },
            ...(required
              ? [{ action: "type_text", args: { text: "fixture" } }]
              : []),
          ],
          milestones: [{ id: "a", required }],
        }),
      },
      executor: {
        async executeStep(step, ctx) {
          if (step.action === "verify_milestone") {
            ctx.milestones.a = { verified: true, id: "a" };
            return { milestone: ctx.milestones.a };
          }
          return {};
        },
      },
    });
    assert.notEqual((await controller.runTask("fixture")).status, "COMPLETED");
  }
});

test("Stage 1 accounts for extra helpers on footprint failure and enforces decimal limits", async () => {
  assert.equal(WARN_THRESHOLD_BYTES, 5500000000);
  assert.equal(HARD_LIMIT_BYTES, 6400000000);
  const m = new MemoryBudgetManager({
    getAppMetrics: () => [{ pid: 123456789, memory: { workingSetSize: 1000 } }],
    getExtraPids: () => [123456788],
    footprintProbe: async () => null,
    ollamaPidsProbe: async () => [],
    pressureProbe: async () => ({ level: "normal" }),
    psRssProbe: async (pids) => {
      assert.deepEqual(pids, [123456788]);
      return 6400000000 - 1024000;
    },
  });
  assert.equal((await m.sample({ force: true })).status, "blocked");
});

test("Stage 1 preserves native target handles and refuses duplicate labels", async () => {
  const item = {
    name: "Save",
    x: 55,
    y: 67,
    target: { window: "window-A", control: { id: "control-A" } },
  };
  let controls = [item],
    calls = 0;
  const executor = new AgentExecutor({
    getControlMap: async () => controls,
    runDesktopStep: async (_, opts) => {
      assert.equal(opts.nativeItem, item);
      calls++;
    },
  });
  const step = { action: "click", args: { target: "Save" } };
  await executor.executeStep(
    step,
    { backend: "native" },
    new AbortController().signal,
  );
  controls = [item, { ...item, x: 155 }];
  await assert.rejects(
    executor.executeStep(step, { backend: "native" }),
    /ambiguous/,
  );
  assert.equal(calls, 1);
});

test("Stage 1 verify_state cannot prove completion from a URL or unrelated origin", async () => {
  const cap = new CapabilityRouter({
    browserCdp: {
      observePage: async () => ({
        url: "https://unrelated.invalid/?next=example.com",
        title: "Alpha",
        visibleText: "Alpha",
        elements: [],
      }),
    },
  });
  for (const criteria of [
    {},
    { expectUrlContains: "unrelated.invalid" },
    { expectText: "Alpha", expectUrlContains: "example.com" },
  ]) {
    const observed = await cap.verifyState(
      { backend: "browser", requestedUrl: "https://example.com" },
      criteria,
    );
    assert.equal(observed.verified, false);
  }
});
