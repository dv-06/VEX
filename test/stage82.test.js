const { test } = require("node:test");
const assert = require("node:assert/strict");
const { AgentPlanner } = require("../app/agent/planner");
const { Outcome, OutcomeMonitor } = require("../app/agent/outcome-monitor");
const { reviewDecision } = require("../app/ai/decision-coordinator");
const contract = require("../app/ai/model-contract");
const { evaluateContract } = require("../app/ai/contract-evaluation");

const goal = "Click Report and verify that Annual results appears.";
const browser = {
  backend: "browser_cdp",
  snapshotId: 4,
  activeTargetId: "t1",
  frameId: "f1",
  loaderId: "d1",
  browserPid: 10,
  url: "https://example.test/reports",
  elements: [
    {
      ref: "e1",
      snapshotId: 4,
      name: "Report",
      role: "link",
      visible: true,
      disabled: false,
      value: "sensitiveFixtureValue",
    },
  ],
};
const proposal = {
  contract_version: "1.0",
  status: "PROPOSED",
  steps: [
    {
      step_id: "step_1",
      action: "click_element",
      target_ref: "e1",
      arguments: {},
      milestone: { kind: "visible_text", expected: "Annual results" },
    },
  ],
};
function approve(evidence_ids) {
  return JSON.stringify({
    contract_version: "1.0",
    decision: "APPROVE",
    reason_code: "aligned",
    evidence_ids,
  });
}

test("Stage 8.2 production browser planning and review share evaluation formats and scope", async () => {
  const production = {};
  const planner = new AgentPlanner({
    managed: true,
    getModel: () => "planner",
    inference: {
      generate: async (request) => {
        production.planner = request;
        return { text: JSON.stringify(proposal) };
      },
    },
  });
  const result = await planner.decideNextAction({
    goal,
    plan: {},
    observation: browser,
  });
  assert.equal(result.step.args.ref, "e1");
  assert.equal(result.contractPlan.proposal.target_ref, "e1");
  const input = {
    objective: goal,
    observation: browser,
    step: result.step,
    target: browser.elements[0],
    contractPlan: result.contractPlan,
    safety: "interactive",
  };
  const verifier = await reviewDecision(
    async (request) => {
      production.verifier = request;
      const body = JSON.parse(request.prompt);
      assert.doesNotMatch(request.prompt, /sensitiveFixtureValue/);
      return { text: approve(body.allowed_evidence_ids) };
    },
    "verifier",
    input,
  );
  assert.equal(verifier.decision, "APPROVE");
  assert.equal(production.planner.releaseAfter, true);
  assert.equal(production.planner.format, contract.plannerFormat);
  const evaluated = await evaluateContract({
    objective: goal,
    read: () => contract.browserContractObservation(browser),
    models: {},
    confirmReleased: () => true,
    record: () => {},
    generate: async (role, request) => {
      assert.deepEqual(request.format, production[role].format);
      assert.equal(request.systemPrompt, production[role].systemPrompt);
      return {
        text:
          role === "planner"
            ? JSON.stringify(proposal)
            : approve(JSON.parse(request.prompt).allowed_evidence_ids),
      };
    },
  });
  assert.equal(evaluated.finalDecision, "APPROVE");
  assert.equal(evaluated.desktopDispatch, false);

  for (let attempt = 0; attempt < 3; attempt++) {
    for (const change of [
      { snapshotId: 5 },
      { activeTargetId: "t2" },
      { frameId: "f2" },
      { loaderId: "d2" },
      { browserPid: 11 },
      { url: "https://changed.test/reports" },
      {
        elements: [...browser.elements, { ...browser.elements[0], ref: "e2" }],
      },
      { elements: [{ ...browser.elements[0], snapshotId: 3 }] },
      { elements: [{ ...browser.elements[0], disabled: true }] },
    ]) {
      const denied = await reviewDecision(
        () => assert.fail("model should not run"),
        "verifier",
        { ...input, observation: { ...browser, ...change } },
      );
      assert.equal(denied.decision, "UNCERTAIN");
    }
  }
});

test("Stage 8.2 review serializes an exact opaque vocabulary and vetoes invalid citations", () => {
  const entries = contract.evidenceEntries([
    ["scope", {}],
    ["target", {}],
    ["milestone", {}],
  ]);
  const { request, evidenceIds } = contract.verifierRequest({
    evidence: entries,
  });
  const payload = JSON.parse(request.prompt);
  assert.deepEqual(
    payload.allowed_evidence_ids,
    entries.map((entry) => entry.evidence_id),
  );
  assert.deepEqual(
    request.format.properties.evidence_ids.items.enum,
    evidenceIds,
  );
  assert.equal(
    contract.validateVerdict(JSON.parse(approve(evidenceIds)), evidenceIds),
    "APPROVE",
  );
  for (const [ids, reason] of [
    [["ev_99"], "UNKNOWN"],
    [["e1"], "UNKNOWN"],
    [["step_1"], "UNKNOWN"],
    [["milestone_1"], "UNKNOWN"],
    [["ev_01", "ev_01"], "DUPLICATE"],
    [[], "MISSING"],
    [["ev_01", "ev_02"], "MISSING"],
  ]) {
    for (let attempt = 0; attempt < 3; attempt++)
      assert.throws(
        () => contract.validateVerdict(JSON.parse(approve(ids)), evidenceIds),
        { code: "VERIFIER_EVIDENCE_" + reason + "_REFERENCE" },
      );
  }
  const changed = contract.verifierRequest({ evidence: entries.slice(0, 2) });
  assert.throws(
    () =>
      contract.validateVerdict(
        JSON.parse(approve(evidenceIds)),
        changed.evidenceIds,
      ),
    /VERIFIER_EVIDENCE_UNKNOWN_REFERENCE/,
  );
  assert.throws(
    () => contract.validateProposal({ ...proposal, contract_version: "2.0" }),
    /PLANNER_SCHEMA_INVALID/,
  );
});

test("Stage 8.2 a proposed milestone cannot substitute for controller outcome evidence", () => {
  const monitor = new OutcomeMonitor();
  const result = {
    step: { action: "click_element", args: { ref: "e1" } },
    before: { ...browser, visibleText: "Report" },
    after: { ...browser, snapshotId: 5, visibleText: "Annual results" },
    expectedMilestone: proposal.steps[0].milestone,
  };
  assert.equal(monitor.classify(result), Outcome.UNCERTAIN);
  result.milestones = { observed: { required: true, verified: true } };
  assert.equal(monitor.classify(result), Outcome.SUCCESS);
  result.after.visibleText = "Unexpected results";
  assert.equal(monitor.classify(result), Outcome.UNCERTAIN);
});

test("Stage 8.2 the real controller routes canonical review through the deterministic veto", async () => {
  const { AgentController } = require("../app/agent/agent");
  const calls = [];
  const planner = new AgentPlanner({
    managed: true,
    getModel: () => "planner",
    inference: {
      generate: async (request) => {
        calls.push("planner");
        assert.equal(request.format, contract.plannerFormat);
        return { text: JSON.stringify(proposal) };
      },
    },
  });
  // A task whose existing goal planner already selected managed browser mode.
  planner.createPlan = async () => ({
    mode: "adaptive",
    category: "browser_search",
    goal,
    steps: [],
    milestones: [{ id: "details_opened", required: true }],
  });
  const controller = new AgentController({
    planner,
    decisionCoordinator: {
      start: async () => ({
        planner,
        verify: (input, signal) =>
          reviewDecision(
            async (request) => {
              calls.push("verifier");
              assert.equal(input.contractPlan.proposal.target_ref, "e1");
              const body = JSON.parse(request.prompt);
              return { text: approve(body.allowed_evidence_ids) };
            },
            "verifier",
            input,
            signal,
          ),
      }),
    },
    executor: {
      observe: async (context) => {
        if (context.backend !== "browser") return null;
        context.lastBrowserSnapshot = browser;
        return browser;
      },
      executeStep: async () => assert.fail("dispatch"),
    },
    verifier: {
      verify: async () => {
        calls.push("deterministic-veto");
        return { decision: "REJECT" };
      },
    },
  });
  const result = await controller.runTask(goal);
  assert.equal(result.status, "BLOCKED");
  assert.deepEqual(calls, ["planner", "verifier", "deterministic-veto"]);
});

test("Stage 8.2 a changed competing evidence set invalidates an otherwise valid review", async () => {
  let reads = 0;
  const observed = contract.browserContractObservation(browser);
  const current = structuredClone(observed);
  current.targets.push({
    ...current.targets[0],
    ref: "e2",
    name: "Another report",
  });
  const result = await evaluateContract({
    objective: goal,
    read: () => (++reads === 3 ? current : observed),
    models: {},
    confirmReleased: () => true,
    record: () => {},
    generate: async (role, request) => ({
      text:
        role === "planner"
          ? JSON.stringify(proposal)
          : approve(JSON.parse(request.prompt).allowed_evidence_ids),
    }),
  });
  assert.equal(result.verifierDecision, "APPROVE");
  assert.equal(result.finalDecision, "UNCERTAIN");
  assert.equal(result.failureStage, "VERIFIER_EVIDENCE_CHANGED");
  assert.equal(result.desktopDispatch, false);
});
