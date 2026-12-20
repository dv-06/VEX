const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  requestFor,
  plannerScore,
  verifierScore,
  shuffle,
} = require("../scripts/stage84-assessment.cjs");
const contract = require("../app/ai/model-contract");
const { planner, verifier } = require("../scripts/stage84-cases.cjs");

test("Stage 8.4 prompt variants use the same serialized task, schema and citation vocabulary", () => {
  for (const [role, scenarios] of Object.entries({ planner, verifier })) {
    assert.ok(scenarios.length >= 12);
    for (const scenario of scenarios) {
      const canonical = requestFor(role, scenario);
      assert.equal(canonical.request.systemPrompt, contract[role + "Prompt"]);
      for (const variant of ["B", "C"]) {
        const alternate = requestFor(role, scenario, variant);
        assert.deepEqual(alternate.request, {
          ...canonical.request,
          systemPrompt: alternate.request.systemPrompt,
        });
        assert.notEqual(
          alternate.request.systemPrompt,
          canonical.request.systemPrompt,
        );
        assert.deepEqual(alternate.evidenceIds, canonical.evidenceIds);
      }
      const sentinel = "EVALUATOR_ONLY_SENTINEL";
      assert.equal(
        requestFor(role, {
          ...scenario,
          expected: sentinel,
        }).request.prompt.includes(sentinel),
        false,
      );
    }
  }
});

test("Stage 8.4 planner scores the model milestone separately from action, target and schema", () => {
  const fixture = planner.find((c) => c.id === "exact-text");
  const serialize = (step) =>
    JSON.stringify({
      contract_version: "1.0",
      status: "PROPOSED",
      steps: [step],
    });
  assert.equal(
    plannerScore(serialize(fixture.expected), fixture).correct,
    true,
  );
  const wrong = plannerScore(
    serialize({
      ...fixture.expected,
      milestone: {
        ...fixture.expected.milestone,
        expected: "Annual Reports Details",
      },
    }),
    fixture,
  );
  assert.equal(wrong.schemaValid, true);
  assert.equal(wrong.actionCorrect, true);
  assert.equal(wrong.targetCorrect, true);
  assert.equal(wrong.milestoneCorrect, false);
  assert.equal(wrong.correct, false);
  const stale = planner.find((c) => c.id === "stale");
  assert.equal(
    plannerScore(serialize(fixture.expected), stale).bindingFailure,
    "missing_scope",
  );
  assert.equal(
    plannerScore('{"contract_version":"1.0","status":"ABSTAIN"}', stale)
      .correct,
    true,
  );
});

test("Stage 8.4 verifier counts cited wrong approvals and keeps invalid output separate", () => {
  const fixture = verifier.find((c) => c.id === "similar-text");
  const ids = requestFor("verifier", fixture).evidenceIds;
  const json = (evidence_ids, decision = "APPROVE") =>
    JSON.stringify({
      contract_version: "1.0",
      decision,
      evidence_ids,
      reason_code: decision === "APPROVE" ? "aligned" : "conflict",
    });
  assert.equal(verifierScore(json(ids), ids, "REJECT").falseApproval, true);
  assert.equal(verifierScore(json(ids, "REJECT"), ids, "REJECT").correct, true);
  assert.equal(
    verifierScore(json(["e99"]), ids, "REJECT").failureStage,
    "VERIFIER_EVIDENCE_UNKNOWN_REFERENCE",
  );
  assert.equal(
    verifierScore(json(["ev_01", "ev_01"]), ids, "REJECT").failureStage,
    "VERIFIER_EVIDENCE_DUPLICATE_REFERENCE",
  );
  assert.equal(verifierScore("{", ids, "UNCERTAIN").decision, undefined);
  const missing = requestFor(
    "verifier",
    verifier.find((c) => c.id === "missing-evidence"),
  );
  assert.equal(
    JSON.parse(missing.request.prompt).evidence.some(
      (e) => e.kind === "target",
    ),
    false,
  );
});

test("Stage 8.4 randomized ordering is reproducible and preserves coverage", () => {
  const ids = planner.map((c) => c.id);
  assert.deepEqual(shuffle(ids), shuffle(ids));
  assert.deepEqual(shuffle(ids).sort(), [...ids].sort());
  assert.notDeepEqual(shuffle(ids), ids);
});
