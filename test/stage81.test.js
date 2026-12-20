const { test } = require("node:test");
const assert = require("node:assert/strict");
const contract = require("../app/ai/model-contract");
const { evaluateContract } = require("../app/ai/contract-evaluation");

const scope = {
  id: "obs",
  generation: 2,
  backend: "browser",
  platform: "darwin",
  tab: "tab",
  frame: "frame",
  document: "doc",
  origin: "https://example.test",
  url: "https://example.test/index",
  processId: 3,
  window: "window",
};
const observation = {
  ...scope,
  complete: true,
  targets: [
    {
      ...scope,
      observationId: scope.id,
      ref: "e1",
      name: "Open report",
      role: "link",
      visible: true,
      disabled: false,
      actionable: true,
      value: "private fixture text",
    },
  ],
};
const step = {
  step_id: "step_1",
  action: "click_element",
  target_ref: "e1",
  arguments: {},
  milestone: { kind: "visible_text", expected: "Annual report details" },
};
const proposal = { contract_version: "1.0", status: "PROPOSED", steps: [step] };
const approval = {
  contract_version: "1.0",
  decision: "APPROVE",
  evidence_ids: ["ev_01", "ev_02", "ev_03"],
  reason_code: "aligned",
};

test("Stage 8.1 Planner accepts one typed step and explicit abstention", () => {
  assert.deepEqual(contract.validateProposal(proposal), step);
  for (const status of ["ABSTAIN", "CLARIFY"])
    assert.equal(
      contract.validateProposal({ contract_version: "1.0", status }),
      null,
    );
  for (const raw of ["", "{", "truncated"])
    assert.throws(() => contract.parse(raw, "PLANNER"), /PLANNER_PARSE_FAILED/);
  for (const mutate of [
    (p) => delete p.contract_version,
    (p) => {
      p.steps[0] = "click_element";
    },
    (p) => {
      p.steps[0].action = "shell";
    },
    (p) => delete p.steps[0].target_ref,
    (p) => {
      p.steps[0].arguments.ref = "e1";
    },
    (p) => {
      p.steps[0].action = "enter_text";
      p.steps[0].arguments = { text: 1, submit: false };
    },
    (p) => delete p.steps[0].milestone,
    (p) => {
      p.steps[0].milestone.expected = "task completed";
    },
    (p) => p.steps.push(p.steps[0]),
    (p) => {
      p.reasoning = "private";
    },
    (p) => {
      p.steps[0].step_id = "???";
    },
  ]) {
    const invalid = structuredClone(proposal);
    mutate(invalid);
    assert.throws(() => contract.validateProposal(invalid), /PLANNER_/);
  }
});

const changes = [
  (o) => {
    o.generation++;
  },
  (o) => {
    o.tab = "other";
  },
  (o) => {
    o.frame = "other";
  },
  (o) => {
    o.document = "other";
  },
  (o) => {
    o.origin = "https://other.test";
  },
  (o) => {
    o.url += "?changed";
  },
  (o) => {
    o.processId++;
  },
  (o) => {
    o.window = "other";
  },
  (o) => {
    o.targets[0].disabled = true;
  },
  (o) => {
    o.targets[0].detached = true;
  },
  (o) => {
    o.targets[0].ref = "e2";
  },
  (o) => o.targets.push({ ...o.targets[0], ref: "e3" }),
  (o) => o.targets.push({ ...o.targets[0] }),
];

test("Stage 8.1 binding fails closed for stale, duplicate and changed identities", () => {
  for (const mutate of changes) {
    const current = structuredClone(observation);
    mutate(current);
    const binding = contract.bindTarget(
      observation,
      current,
      step,
      "Open report",
    );
    assert.ok(binding.reason);
    assert.equal(binding.planner_proposed_target_ref, "e1");
  }
  assert.equal(
    contract.bindTarget(observation, observation, {
      ...step,
      target_ref: "e99",
    }).reason,
    "missing_or_duplicate_ref",
  );
  assert.equal(
    contract.bindTarget(observation, observation, {
      ...step,
      action: "enter_text",
    }).reason,
    "incompatible_action",
  );
  const binding = contract.bindTarget(
    observation,
    observation,
    step,
    "Open report",
  );
  assert.equal(binding.reason, undefined);
  assert.equal(binding.independently_resolved_target_ref, "e1");
  assert.equal(binding.resolvedTarget.value, undefined);
});

test("Stage 8.1 Verifier separates syntax, decision and reference validation", () => {
  const refs = approval.evidence_ids;
  assert.equal(contract.validateVerdict(approval, refs), "APPROVE");
  assert.throws(
    () => contract.validateVerdict({ ...approval, evidence_ids: [] }, []),
    /VERIFIER_EVIDENCE_MISSING_REFERENCE/,
  );
  for (const [decision, reason_code] of [
    ["REJECT", "conflict"],
    ["UNCERTAIN", "incomplete"],
  ])
    assert.equal(
      contract.validateVerdict({ ...approval, decision, reason_code }, refs),
      decision,
    );
  for (const evidence_ids of [
    [],
    ["ev_01", "ev_02"],
    ["unknown"],
    ["ev_01", "ev_01"],
  ])
    assert.throws(
      () => contract.validateVerdict({ ...approval, evidence_ids }, refs),
      /VERIFIER_EVIDENCE/,
    );
  assert.throws(
    () => contract.validateVerdict({ ...approval, decision: "YES" }, refs),
    /VERIFIER_SCHEMA/,
  );
  for (const raw of ["", "{", '{"decision":'])
    assert.throws(
      () => contract.parse(raw, "VERIFIER"),
      /VERIFIER_PARSE_FAILED/,
    );
});

async function scenario(options = {}) {
  let resident = false;
  let reads = 0;
  const roles = [];
  const records = [];
  const result = await evaluateContract({
    objective: "Open report and verify that Annual report details appears.",
    models: {},
    read: () => {
      reads++;
      if (reads === options.badRead) throw Error("observation unavailable");
      return reads === 3 && options.final ? options.final : observation;
    },
    generate: async (role, request) => {
      assert.equal(resident, false);
      assert.equal(request.releaseAfter, true);
      assert.equal(request.prompt.includes("private fixture text"), false);
      roles.push(role);
      resident = true;
      if (options.error && role === "verifier")
        throw Object.assign(Error("deadline"), { code: "MODEL_TIMEOUT" });
      return {
        text:
          role === "planner"
            ? (options.planner ?? JSON.stringify(proposal))
            : (options.verifier ?? JSON.stringify(approval)),
      };
    },
    confirmReleased: () => {
      resident = roles.length === options.badRelease;
      if (roles.length === 1) options.abort?.abort();
      return !resident;
    },
    signal: options.abort?.signal,
    record: (row) => {
      if (options.badRecord) throw Error("disk unavailable");
      records.push(row);
    },
  });
  assert.equal(result.desktopDispatch, false);
  assert.equal(JSON.stringify(result).includes("private fixture text"), false);
  if (!options.badRecord) assert.deepEqual(records, [result]);
  return { result, roles };
}

test("Stage 8.1 sequential review confirms release and preserves precise failures", async () => {
  const ok = await scenario();
  assert.equal(ok.result.finalDecision, "APPROVE");
  assert.deepEqual(ok.roles, ["planner", "verifier"]);
  for (const phase of Object.values(ok.result.phases))
    assert.equal(phase.unloadConfirmed, true);
  for (const [options, failure, calls] of [
    [{ planner: "{" }, "PLANNER_PARSE_FAILED", 1],
    [{ planner: "{}" }, "PLANNER_SCHEMA_INVALID", 1],
    [
      { planner: '{"contract_version":"1.0","status":"ABSTAIN"}' },
      "PLANNER_ABSTAINED",
      1,
    ],
    [{ badRelease: 1 }, "PLANNER_MODEL_RELEASE_FAILED", 1],
    [{ badRead: 2 }, "VERIFIER_EVIDENCE_INVALID", 1],
    [{ abort: new AbortController() }, "HANDOFF_CANCELLED", 1],
    [{ error: true }, "VERIFIER_INFERENCE_FAILED", 2],
    [{ verifier: "{" }, "VERIFIER_PARSE_FAILED", 2],
    [{ badRelease: 2 }, "VERIFIER_MODEL_RELEASE_FAILED", 2],
    [{ badRecord: true }, "EVALUATION_RECORD_FAILED", 2],
  ]) {
    const { result, roles } = await scenario(options);
    assert.equal(result.failureStage, failure);
    assert.equal(result.finalDecision, "UNCERTAIN");
    assert.equal(roles.length, calls);
  }
});

test("Stage 8.1 vetoes 39 approvals after authoritative evidence changes", async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const mutate of changes) {
      const final = structuredClone(observation);
      mutate(final);
      const { result } = await scenario({ final });
      assert.equal(result.verifierDecision, "APPROVE");
      assert.equal(result.finalDecision, "UNCERTAIN");
      assert.equal(result.failureStage, "VERIFIER_EVIDENCE_INVALID");
    }
  }
});
