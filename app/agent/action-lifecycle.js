const { randomUUID } = require("node:crypto");

const JOURNAL = "agent.actionAttempts.v1";
const MUTATIONS = new Set([
  "click",
  "click_optional",
  "click_element",
  "select_option",
  "enter_text",
  "type_text",
  "press_key",
  "scroll",
  "navigate",
  "open_url",
  "open_file",
  "open_application",
  "focus_application",
]);
const TRANSITIONS = {
  proposed: ["policy_checked", "closed"],
  policy_checked: ["verified", "closed"],
  verified: ["dispatch_intent", "closed"],
  dispatch_intent: ["observing", "uncertain", "closed"],
  observing: ["settled", "uncertain", "closed"],
  uncertain: ["reviewed"],
};

function transition(record, phase, extra = {}) {
  if (!TRANSITIONS[record.phase]?.includes(phase))
    throw Error(`Invalid action transition from ${record.phase} to ${phase}`);
  return { ...record, ...extra, phase };
}

function createAttempt(
  taskId,
  stepIndex,
  action,
  observation,
  backend,
  platform,
  risk,
) {
  return {
    actionId: randomUUID(),
    attemptId: randomUUID(),
    taskId,
    stepId: `${taskId}:${stepIndex}`,
    action,
    backend,
    platform,
    risk,
    observationId: observation?.snapshotId ?? null,
    createdAt: Date.now(),
    approvalState: "not_required",
    dispatchState: "not_dispatched",
    verificationState: "UNCERTAIN",
    retryEligible: false,
    reason: "",
    phase: "proposed",
  };
}

class AttemptJournal {
  constructor(store) {
    this.store = store;
    this.records = [];
  }

  read() {
    if (!this.store) return this.records;
    const records = this.store.getSetting(JOURNAL, [], { strict: true });
    if (
      !Array.isArray(records) ||
      records.some(
        (record) =>
          !record?.attemptId ||
          !record.taskId ||
          ![
            ...Object.keys(TRANSITIONS),
            "closed",
            "settled",
            "reviewed",
          ].includes(record.phase),
      )
    )
      throw Error("Blocked: action journal unavailable");
    return records;
  }

  save(record) {
    const all = [
      record,
      ...this.read().filter((r) => r.attemptId !== record.attemptId),
    ];
    const pending = all.filter(isUnresolved);
    const recent = all.filter((r) => !isUnresolved(r)).slice(0, 100);
    const records = [...pending, ...recent];
    if (this.store) this.store.setSetting(JOURNAL, records);
    else this.records = records;
  }

  saveFixture(record, { admission = false } = {}) {
    if (typeof this.store?.withDurableSettings !== "function")
      throw Error("Blocked: durable attempt storage unavailable");
    this.store.withDurableSettings(() => {
      if (admission && this.read().some((prior) =>
        isUnresolved(prior) || prior.nativeFixture?.requestId === record.nativeFixture.requestId
      ))
        throw Error("Blocked: duplicate request or unresolved attempt");
      this.save(record);
    });
  }

  unresolved() {
    return this.read().filter(isUnresolved);
  }
}

function isUnresolved(record) {
  return ["dispatch_intent", "observing", "uncertain"].includes(record.phase);
}

class EvidenceVerifier {
  constructor({ requireTargetEvidence = true } = {}) {
    this.requireTargetEvidence = requireTargetEvidence;
  }

  async verify({ objective, step, observation, target, backend }) {
    if (!objective || !step.action)
      return { decision: "UNCERTAIN", reason: "missing_proposal" };
    if (
      observation?.captchaDetected ||
      target?.disabled ||
      target?.visible === false ||
      target?.ambiguous
    )
      return { decision: "REJECT", reason: "contradictory_observation" };
    if (step.args?.ref && target && target.ref !== step.args.ref)
      return { decision: "REJECT", reason: "wrong_target" };
    if (
      this.requireTargetEvidence &&
      backend === "browser" &&
      step.args?.ref &&
      !target
    )
      return { decision: "UNCERTAIN", reason: "missing_target" };
    return { decision: "APPROVE", reason: "deterministic_checks_passed" };
  }
}

module.exports = {
  AttemptJournal,
  EvidenceVerifier,
  MUTATIONS,
  createAttempt,
  transition,
};
