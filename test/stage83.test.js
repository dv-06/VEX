const { test } = require("node:test");
const assert = require("node:assert/strict");
const { evaluateContract } = require("../app/ai/contract-evaluation");
const { reviewDecision } = require("../app/ai/decision-coordinator");
const { browserContractObservation } = require("../app/ai/model-contract");
const {
  assessOutcome,
  requestedOutcome,
  observedOutcome,
} = require("../app/agent/outcome-semantics");
const { Outcome, OutcomeMonitor } = require("../app/agent/outcome-monitor");

const objective =
  "Click Report. Then verify that Annual Report Details appears.";
const url = "https://example.test/Report?view=full";
const page = {
  backend: "browser_cdp",
  snapshotId: 10,
  activeTargetId: "tab",
  frameId: "main",
  loaderId: "document",
  browserPid: 4,
  url: "https://example.test/",
  visibleText: "Reports",
  elements: [
    {
      snapshotId: 10,
      ref: "e1",
      name: "Report",
      role: "link",
      href: url,
      visible: true,
      disabled: false,
    },
  ],
};
const observed = browserContractObservation(page);
const milestone = (expected, kind = "visible_text") => ({ kind, expected });
const proposal = (expected = "Annual Report Details", kind) => ({
  step_id: "step_1",
  action: "click_element",
  target_ref: "e1",
  arguments: {},
  milestone: milestone(expected, kind),
});

function approval(request, extra) {
  return JSON.stringify({
    contract_version: "1.0",
    decision: "APPROVE",
    evidence_ids: JSON.parse(request.prompt).allowed_evidence_ids,
    reason_code: "aligned",
    ...extra,
  });
}

test("Stage 8.3 preserves explicit literal outcomes and rejects unsupported interpretations", () => {
  assert.deepEqual(
    requestedOutcome('Click Report and verify that "ميزانية  2026!" appears.'),
    { provenance: "explicit", kind: "visible_text", value: "ميزانية  2026!" },
  );
  assert.equal(
    assessOutcome(objective, proposal(), observed.targets[0]).decision,
    "SUPPORTED",
  );
  for (const wrong of [
    proposal("Annual Report Summary"),
    proposal("annual report details"),
    proposal("Annual Reports Details"),
    proposal("Annual  Report Details"),
    proposal(url, "url"),
    { ...proposal(), milestone: undefined },
  ])
    assert.notEqual(
      assessOutcome(objective, wrong, observed.targets[0]).decision,
      "SUPPORTED",
    );
  for (const uncertain of [
    "Click Report and verify that Annual Report Details or Summary appears.",
    "Click Report and verify that the correct page opens.",
    "Click Report and verify that Details appears. Then verify that Summary appears.",
    "Click Report and make sure the correct report opens.",
    "Click Report and do not verify that Annual Report Details appears.",
  ])
    assert.equal(
      assessOutcome(uncertain, proposal(), observed.targets[0]).decision,
      "UNCERTAIN",
    );
  assert.equal(
    assessOutcome(objective, proposal()).interpretation.provenance,
    "explicit_match",
  );
  assert.equal(
    assessOutcome(objective, proposal("Summary")).interpretation.provenance,
    "unresolved",
  );
  const changed = objective.replace("Details", "Summary");
  assert.equal(
    assessOutcome(changed, proposal(), observed.targets[0]).reason,
    "explicit_outcome_mismatch",
  );
});

test("Stage 8.3 exact URL semantics reject origin, destination, query and action disagreement", () => {
  const goal = `Navigate to ${url}. Then verify that the URL is "${url}".`;
  const navigate = {
    action: "navigate",
    arguments: { url },
    milestone: milestone(url, "url"),
  };
  assert.equal(assessOutcome(goal, navigate).decision, "SUPPORTED");
  for (const wrong of [
    "https://example.test/report?view=full",
    "https://example.test/Report?view=summary",
    "https://example.test.evil.test/Report?view=full",
    "https://example.test/Report?view=full#other",
    "https://user:secret@example.test/Report?view=full",
  ]) {
    assert.equal(
      assessOutcome(goal, { ...navigate, milestone: milestone(wrong, "url") })
        .decision,
      "REJECT",
    );
    assert.equal(
      assessOutcome(goal, { ...navigate, arguments: { url: wrong } }).decision,
      "REJECT",
    );
    assert.equal(
      observedOutcome(navigate.milestone, page, { url: wrong }),
      false,
    );
  }
  assert.equal(observedOutcome(navigate.milestone, page, { url }), true);
  assert.equal(
    assessOutcome(
      `Click Report and verify that the URL is "${url}".`,
      proposal(url, "url"),
      { href: "https://other.example.test/Report" },
    ).reason,
    "link_destination_mismatch",
  );
});

test("Stage 8.3 inferred milestones need an observed destination or selected option readback", () => {
  assert.equal(
    assessOutcome("Open Report", proposal(url, "url"), observed.targets[0])
      .basis,
    "observed_link_destination",
  );
  assert.equal(
    assessOutcome("Open Report", proposal(), observed.targets[0]).reason,
    "unsupported_inferred_outcome",
  );
  const step = {
    action: "select_option",
    arguments: { option: "Annual" },
    milestone: milestone("Annual"),
  };
  const options = [
    { label: "Annual", disabled: false },
    { label: "Quarterly", disabled: false },
  ];
  const target = {
    name: "Period",
    tag: "select",
    visible: true,
    disabled: false,
    options,
  };
  assert.equal(
    assessOutcome("Select Annual for Period", step, target).basis,
    "observed_option",
  );
  assert.equal(
    assessOutcome("Select Annual for Period", step, { ...target, options: [] })
      .decision,
    "UNCERTAIN",
  );
  const monitor = new OutcomeMonitor();
  const evidence = {
    step: { action: step.action, args: step.arguments },
    target,
    before: page,
    expectedMilestone: step.milestone,
    outcomeBasis: "observed_option",
  };
  assert.equal(
    monitor.classify({
      ...evidence,
      after: {
        ...page,
        snapshotId: 11,
        elements: [{ ...target, selectedIndex: 0 }],
      },
    }),
    Outcome.SUCCESS,
  );
  assert.equal(
    monitor.classify({
      ...evidence,
      after: {
        ...page,
        snapshotId: 11,
        elements: [{ ...target, selectedIndex: 1 }],
      },
    }),
    Outcome.FAILURE,
  );
  assert.equal(
    observedOutcome(
      proposal().milestone,
      { visibleText: "Annual Report Details" },
      { visibleText: "Annual Report Details" },
    ),
    false,
  );
});

async function evaluate(
  step,
  verifier = approval,
  signal,
  confirmReleased = () => true,
) {
  const roles = [];
  const result = await evaluateContract({
    objective,
    models: {},
    read: () => observed,
    signal,
    confirmReleased,
    record: () => {},
    generate: async (role, request) => {
      roles.push(role);
      if (role === "planner")
        return {
          text: JSON.stringify({
            contract_version: "1.0",
            status: "PROPOSED",
            steps: [step],
          }),
        };
      return { text: verifier(request) };
    },
  });
  return { ...result, roles };
}

test("Stage 8.3 blocks 24 wrong-outcome approvals across evaluation and production", async () => {
  for (let repetition = 0; repetition < 3; repetition++) {
    for (const step of [
      proposal("Annual Report Summary"),
      proposal("Annual Reports Details"),
      proposal(url, "url"),
      proposal("Annual  Report Details"),
    ]) {
      const checked = await evaluate(step);
      assert.deepEqual(checked.roles, ["planner", "verifier"]);
      assert.equal(checked.verifierDecision, "APPROVE");
      assert.equal(checked.finalDecision, "REJECT");
      assert.equal(checked.failureStage, "OUTCOME_SEMANTICS_BLOCKED");
      assert.equal(checked.desktopDispatch, false);
      const live = await reviewDecision(
        async (request) => ({ text: approval(request) }),
        "verifier",
        {
          objective,
          observation: page,
          step: { action: step.action, args: { ref: "e1" } },
          target: page.elements[0],
          contractPlan: { observed, proposal: step },
        },
      );
      assert.equal(live.modelDecision, "APPROVE");
      assert.equal(live.decision, "REJECT");
    }
  }
});

test("Stage 8.3 preserves semantic, malformed, cancellation and release boundaries", async () => {
  assert.equal((await evaluate(proposal())).finalDecision, "APPROVE");
  assert.equal(
    (await evaluate(proposal(), () => "{")).failureStage,
    "VERIFIER_PARSE_FAILED",
  );
  assert.equal(
    (
      await evaluate(proposal(), (request) =>
        approval(request, { evidence_ids: [] }),
      )
    ).failureStage,
    "VERIFIER_EVIDENCE_MISSING_REFERENCE",
  );
  const aborted = new AbortController();
  const cancelled = await evaluate(proposal(), approval, aborted.signal, () => {
    aborted.abort();
    return true;
  });
  assert.equal(cancelled.failureStage, "HANDOFF_CANCELLED");
  assert.deepEqual(cancelled.roles, ["planner"]);
  const unreleased = await evaluate(
    proposal(),
    approval,
    undefined,
    () => false,
  );
  assert.equal(unreleased.failureStage, "PLANNER_MODEL_RELEASE_FAILED");
  assert.deepEqual(unreleased.roles, ["planner"]);
});
