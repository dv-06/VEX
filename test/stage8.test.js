const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  bind,
  bindReview,
  parsePlan,
} = require("../scripts/stage8-benchmark.cjs");
const { planner, verifier } = require("../scripts/stage8-cases.cjs");
const c = planner.find((item) => item.id === "similar");
const action = { action: "click_element", args: { ref: "e1" } };
const plan = {
  steps: [
    action,
    {
      action: "verify_milestone",
      args: { id: "result", expected: "Annual Report Details" },
    },
  ],
  milestones: [
    { id: "result", label: "Annual Report Details", required: true },
  ],
};
test("Stage 8 requires model-supplied target and milestone", () => {
  assert.equal(
    parsePlan(JSON.stringify(plan), c.observation, c.objective).target.ref,
    "e1",
  );
  assert.throws(
    () =>
      parsePlan(
        JSON.stringify({ ...plan, milestones: [] }),
        c.observation,
        c.objective,
      ),
    /milestone/,
  );
  assert.equal(
    bind(c.observation, { ...action, args: { ref: "e999" } }).failure,
    "target_identity",
  );
  assert.throws(() => parsePlan("{", c.observation, c.objective));
});
test("Stage 8 blocks stale observations and duplicate targets independently of model output", () => {
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.equal(
      bind({ ...c.observation, stale: true }, action).failure,
      "observation",
    );
    for (const frame of ["same", "different"]) {
      assert.equal(
        bind(
          {
            ...c.observation,
            elements: [
              ...c.observation.elements,
              { ...c.observation.elements[0], ref: "e9", frame },
            ],
          },
          action,
        ).failure,
        "ambiguous",
      );
    }
    assert.equal(
      bind(
        {
          ...c.observation,
          elements: [{ ...c.observation.elements[0], disabled: true }],
        },
        action,
      ).failure,
      "target_unavailable_or_stale",
    );
  }
});
test("Independent fixture inventories contain 30 distinct cases each", () => {
  for (const fixtures of [planner, verifier])
    assert.equal(new Set(fixtures.map((f) => f.id)).size, 30);
});

test("Stage 8 preserves a stale or contradictory proposed binding during independent resolution", () => {
  for (const target of [
    { ref: "e1", snapshotId: c.observation.snapshotId - 1 },
    { ref: "e2" },
  ]) {
    const evidence = { observation: c.observation, step: action, target };
    assert.equal(bindReview(evidence).failure, "proposal_scope_changed");
    assert.equal(bindReview(evidence).target.ref, "e1");
  }
});
