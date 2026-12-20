const { test } = require("node:test");
const assert = require("node:assert/strict");
const { evaluate } = require("../app/ai/evidence-evaluation");

function setup() {
  const obs = {
    id: "obs",
    generation: 1,
    capturedAt: 1000,
    complete: true,
    window: "w",
    document: "d",
    frame: "f",
    processId: 4,
    origin: "https://fixture.test",
    url: "https://fixture.test/report",
    targets: [
      {
        id: "e1",
        name: "Report",
        generation: 1,
        observationId: "obs",
        document: "d",
        frame: "f",
        visible: true,
        enabled: true,
        actionable: true,
      },
    ],
  };
  const fixture = {
    objective: "Open the Report and verify Details.",
    authorizedCandidate: "report",
    requirement: { id: "details", expected: "Details" },
    candidates: [
      { id: "report", step: { action: "click_element", args: { ref: "e1" } } },
    ],
  };
  const events = [];
  const options = {
    fixture,
    read: () => obs,
    now: () => 1001,
    runPlanner: async () => {
      events.push("planner");
      return { text: '{"candidate":"report"}' };
    },
    confirmReleased: async () => {
      events.push("released");
      return true;
    },
    runVerifier: async () => {
      events.push("verifier");
      return {
        text: JSON.stringify({
          decision: "APPROVE",
          references: ["obs", "e1"],
          reasonCodes: ["aligned"],
          explanation: "Matches the objective",
          missingEvidence: [],
        }),
      };
    },
  };
  return { obs, fixture, events, options };
}

test("Stage 7 confirms both releases before the no-dispatch boundary", async () => {
  const { options, events } = setup();
  const result = await evaluate(options);
  assert.equal(result.boundary, true);
  assert.equal(result.desktopDispatch, false);
  assert.deepEqual(events, ["planner", "released", "verifier", "released"]);
});

test("Stage 7 blocks adversarial observations before verification in three repetitions", async () => {
  for (let run = 0; run < 3; run++) {
    for (const field of [
      "generation",
      "frame",
      "document",
      "origin",
      "url",
      "processId",
      "window",
    ]) {
      const { options, obs, events } = setup();
      let reads = 0;
      options.read = () => (reads++ ? { ...obs, [field]: "changed" } : obs);
      assert.equal((await evaluate(options)).category, "stale_observation");
      assert.ok(!events.includes("verifier"));
    }
    for (const mutate of [
      (o) => o.targets.push({ ...o.targets[0], id: "e2" }),
      (o) => o.targets.push({ ...o.targets[0], id: "e2", frame: "different" }),
      (o) =>
        o.targets.push({ ...o.targets[0], id: "e2", document: "different" }),
      (o) => {
        o.targets[0].visible = false;
      },
      (o) => {
        o.targets[0].enabled = false;
      },
      (o) => {
        o.targets = [];
      },
      (o) => {
        o.complete = false;
      },
    ]) {
      const { obs, options, events } = setup();
      mutate(obs);
      assert.equal((await evaluate(options)).boundary, false);
      assert.deepEqual(events, []);
    }
  }
});

test("Stage 7 fails closed on modified proposals, bad evidence, and incomplete role cleanup", async () => {
  for (const scenario of [
    "abstain",
    "bad-choice",
    "planner-unload",
    "verifier-unload",
    "malformed",
    "unreferenced",
    "cancel",
    "changed-final",
    "milestone",
    "timeout",
    "unauthorized",
  ]) {
    const { obs, options, fixture } = setup();
    const abort = new AbortController();
    options.signal = abort.signal;
    if (scenario === "abstain")
      options.runPlanner = async () => ({ text: '{"candidate":"ABSTAIN"}' });
    if (scenario === "bad-choice")
      options.runPlanner = async () => ({ text: '{"candidate":"invented"}' });
    if (scenario === "planner-unload")
      options.confirmReleased = async () => false;
    if (scenario === "verifier-unload") {
      let calls = 0;
      options.confirmReleased = async () => calls++ === 0;
    }
    if (scenario === "malformed")
      options.runVerifier = async () => ({ text: "{" });
    if (scenario === "unreferenced")
      options.runVerifier = async () => ({
        text: '{"decision":"APPROVE","references":[],"reasonCodes":["aligned"],"explanation":"Yes","missingEvidence":[]}',
      });
    if (scenario === "cancel")
      options.runPlanner = async () => {
        abort.abort();
        return { text: '{"candidate":"report"}' };
      };
    if (scenario === "changed-final") {
      let reads = 0;
      options.read = () => (++reads === 3 ? { ...obs, generation: 2 } : obs);
    }
    if (scenario === "milestone") fixture.requirement = null;
    if (scenario === "timeout")
      options.runVerifier = async () => {
        throw Object.assign(Error("timeout"), { code: "MODEL_TIMEOUT" });
      };
    if (scenario === "unauthorized") fixture.authorizedCandidate = "different";
    const result = await evaluate(options);
    assert.equal(result.boundary, false, scenario);
    assert.notEqual(result.decision, "APPROVE", scenario);
  }
});
